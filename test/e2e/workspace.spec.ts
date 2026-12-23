// Real-browser run of the workspace: what happy-dom cannot exercise, i.e. layout and real input.
// Desktop project (1440x900, the tablet profile): dragging split dividers and the docked drawer's
// edge, dragging tabs to reorder, to another group and into a new split, and the live switch to the
// phone profile. Phone project (iPhone-sized, touch): edge swipes that pull the drawers in and out,
// the scrim, the bottom navigation bar and the tab switcher.
//
// The other owners' code does not exist in this branch, so the spec bundles the workspace modules
// itself with a stand-in app (workspace/testing.ts), swaps ui/'s `Menu` and `Notice` skeletons for
// fakes at bundle time, and loads the result into an empty page on a made-up origin. It needs nothing
// from the HakDoc server. The stylesheet below is a test fixture, not app CSS: it holds just the
// structural rules the DOM contract assumes (flex rows and columns, where a handle sits, which drawer
// floats), so that pointer positions mean something.
import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { build, type Plugin } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://workspace.test';

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const HakDocWs: any;

const ENTRY = `
import { installGlobals } from './web/src/obsidian/base/globals/index';
import { Platform, applyPlatformBodyClasses } from './web/src/obsidian/base/platform';
import { registerBuiltins } from './web/src/obsidian/workspace/builtins';
import { createFakeApp, registerNoteView, NoteView } from './web/src/obsidian/workspace/testing';
import { FakeMenu } from './web/src/obsidian/workspace/testing-ui';
import { ItemView } from './web/src/obsidian/workspace/views';

export { Platform, FakeMenu, NoteView };
export let fake, app, workspace;
export const events = [];

class PaneView extends ItemView {
  getViewType() { return 'pane'; }
  getDisplayText() { return 'Pane'; }
  async onOpen() { this.contentEl.createDiv({ text: 'pane content', cls: 'pane-content' }); }
}

export async function start(layout) {
  installGlobals(window);
  applyPlatformBodyClasses(document);
  const adapterFiles = layout ? { '.obsidian/workspace-mobile.json': JSON.stringify(layout) } : {};
  fake = createFakeApp({ files: { 'Welcome.md': 'welcome text', 'Alpha.md': 'alpha text', 'Beta.md': 'beta text', 'Gamma.md': 'gamma text' }, adapterFiles });
  app = fake.app;
  workspace = fake.workspace;
  registerBuiltins(app);
  registerNoteView(app);
  app.viewRegistry.registerView('pane', (leaf) => new PaneView(leaf));
  document.body.appendChild(app.dom.appContainerEl);
  app.keymap.listen(window);
  for (const name of ['layout-ready', 'active-leaf-change', 'file-open', 'layout-change']) workspace.on(name, () => events.push(name));
  await workspace.loadLayout();
  workspace.markLayoutReady();
  await workspace.layoutReadyCallbacksDone;
  await new Promise((resolve) => setTimeout(resolve, 50));
}

/** Opens the named notes as tabs of the first tab group; the last one ends up active. */
export async function openTabs(names) {
  let leaf = workspace.getLeaf(false);
  for (let i = 0; i < names.length; i++) {
    if (i > 0) leaf = workspace.getLeaf('tab');
    await leaf.openFile(fake.file(names[i] + '.md'), { active: true });
  }
}

export function tabTitles() {
  return workspace.getRootTabGroups().map((group) => group.children.map((leaf) => leaf.getDisplayText()));
}

export function tree(item = workspace.rootSplit) {
  if (item.type === 'leaf') return item.getDisplayText();
  const kind = item.type === 'split' ? item.direction : item.type;
  return { [kind]: item.children.map((child) => tree(child)) };
}
`;

const FIXTURE_CSS = `
html, body { margin: 0; height: 100%; font: 13px/1.4 system-ui, sans-serif; overscroll-behavior: none; }
.app-container { display: flex; flex-direction: column; height: 100vh; }
.horizontal-main-container { flex: 1; min-height: 0; display: flex; }
.workspace { flex: 1; display: flex; position: relative; min-width: 0; overflow: hidden; }
.status-bar { display: none; }

.workspace-split { display: flex; flex: 1 1 0; min-width: 0; min-height: 0; position: relative; }
.workspace-split.mod-vertical { flex-direction: row; }
.workspace-split.mod-horizontal { flex-direction: column; }
.workspace-tabs { display: flex; flex-direction: column; flex: 1 1 0; min-width: 0; min-height: 0; position: relative; }
.workspace-tab-header-container { display: flex; flex: none; height: 40px; background: #eee; }
.workspace-tab-header-container-inner { display: flex; flex: 1; min-width: 0; }
.workspace-tab-header { flex: none; width: 150px; display: flex; align-items: center; box-sizing: border-box; border-right: 1px solid #ccc; }
.workspace-tab-header.is-active { background: #fff; }
.workspace-tab-header-inner { display: flex; flex: 1; min-width: 0; align-items: center; padding: 0 6px; gap: 4px; }
.workspace-tab-header-inner-title { flex: 1; overflow: hidden; white-space: nowrap; }
.workspace-tab-header-new-tab, .workspace-tab-header-tab-list, .sidebar-toggle-button { flex: none; width: 32px; display: flex; align-items: center; justify-content: center; }
.workspace-tab-header-spacer { flex: 0 1 40px; }
.workspace-tab-container { display: flex; flex: 1; min-height: 0; position: relative; }
.workspace-leaf { display: flex; flex-direction: column; flex: 1; min-width: 0; position: relative; }
.workspace-leaf-content { display: flex; flex-direction: column; flex: 1; min-height: 0; }
.view-header { display: flex; flex: none; height: 38px; align-items: center; }
.view-header-title-container { flex: 1; min-width: 0; }
.view-content { flex: 1; overflow: auto; }
.view-content textarea { width: 100%; height: 100%; box-sizing: border-box; border: 0; resize: none; }
svg.svg-icon { width: 16px; height: 16px; }

/* Every item carries a handle; the one that works is on an item that has a previous sibling in a split. */
hr.workspace-leaf-resize-handle { position: absolute; margin: 0; border: 0; padding: 0; z-index: 5; background: transparent; touch-action: none; display: none; }
.workspace-split.mod-vertical > * ~ * > hr.workspace-leaf-resize-handle { display: block; left: -4px; top: 0; bottom: 0; width: 8px; cursor: col-resize; }
.workspace-split.mod-horizontal > * ~ * > hr.workspace-leaf-resize-handle { display: block; top: -4px; left: 0; right: 0; height: 8px; cursor: row-resize; }
/* The first child of a split has nothing before it to resize against (its previous sibling is the split's own handle). */
.workspace-split > hr + * > hr.workspace-leaf-resize-handle, .workspace-leaf > hr.workspace-leaf-resize-handle { display: none !important; }

.workspace-drawer { display: flex; flex: none; position: absolute; top: 0; bottom: 0; z-index: 10; width: min(84vw, 320px); background: #fafafa; box-sizing: border-box; transition: transform 0.15s; }
.workspace-drawer.mod-left { left: 0; border-right: 1px solid #ccc; }
.workspace-drawer.mod-right { right: 0; border-left: 1px solid #ccc; }
.workspace-drawer.is-swiping { transition: none; }
.workspace-drawer.is-pinned { position: relative; width: 350px; z-index: auto; }
.workspace-drawer-inner { display: flex; flex-direction: column; flex: 1; min-width: 0; }
.workspace-drawer-ribbon { display: flex; flex: none; }
.side-dock-actions { display: flex; }
.workspace-drawer-header { display: flex; flex: none; align-items: center; min-height: 44px; }
.workspace-drawer-header-left { flex: 1; min-width: 0; }
.workspace-drawer-tab-container, .workspace-drawer-active-tab-container { display: flex; flex-direction: column; flex: 1; min-height: 0; }
.workspace-drawer-tab-options.is-collapsed .workspace-drawer-tab-options-list { display: none; }
.workspace-drawer-active-tab-content { display: flex; flex: 1; min-height: 0; }
.workspace-drawer.is-pinned > hr.workspace-leaf-resize-handle { display: block; top: 0; bottom: 0; width: 8px; cursor: col-resize; }
.workspace-drawer.mod-left > hr.workspace-leaf-resize-handle { right: -4px; }
.workspace-drawer.mod-right > hr.workspace-leaf-resize-handle { left: -4px; }
.workspace-drawer-backdrop { position: absolute; inset: 0; z-index: 9; background: rgba(0, 0, 0, 0.4); }
.workspace-drop-overlay { background: rgba(80, 120, 255, 0.3); z-index: 20; }

.mobile-navbar { display: none; flex: none; height: 52px; }
.mobile-navbar-actions { display: flex; flex: 1; }
.mobile-navbar-action { display: flex; flex: 1; align-items: stretch; justify-content: center; position: relative; }
.mobile-navbar-action > .clickable-icon { display: flex; flex: 1; align-items: center; justify-content: center; min-height: 44px; background: none; border: 0; }
body.is-phone .mobile-navbar { display: flex; }
body.is-phone .workspace-tab-header-container { height: 0; overflow: hidden; }
.mobile-tab-switcher { position: fixed; inset: 0; z-index: 30; background: #ddd; display: flex; flex-direction: column; }
.mobile-tab-switcher-scroll { flex: 1; overflow: auto; }
.mobile-tab-group-container { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; padding: 12px; }
.mobile-tab { min-height: 120px; background: #fff; position: relative; }
.mobile-tab .close-button { position: absolute; top: 0; right: 0; width: 44px; height: 44px; }
.mobile-tab-switcher-menubar { display: flex; flex: none; height: 52px; }
.mobile-tab-switcher-menu-spacer { flex: 1; }
.mobile-tab-switcher-menu-button { min-width: 44px; min-height: 44px; }
`;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/bundle.css"><link rel="stylesheet" href="/fixture.css"></head><body><script src="/bundle.js"></script></body></html>`;

let bundle: { js: string; css: string };

// ui/ is another owner's and still a skeleton whose constructors throw: the page gets small fakes instead.
const uiFakes: Plugin = {
  name: 'ui-fakes',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /\/ui\/(menu|notice)$/ }, () => ({ path: 'ui-fakes', namespace: 'ui-fakes' }));
    pluginBuild.onLoad({ filter: /.*/, namespace: 'ui-fakes' }, () => ({
      contents: `
        export { FakeMenu as Menu, FakeMenuItem as MenuItem, FakeNotice as Notice } from './web/src/obsidian/workspace/testing-ui';
        export class MenuSeparator {}
      `,
      resolveDir: root,
      loader: 'ts',
    }));
  },
};

test.beforeAll(async () => {
  const result = await build({
    stdin: { contents: ENTRY, resolveDir: root, loader: 'ts' },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'HakDocWs',
    target: 'es2022',
    outdir: 'out',
    logLevel: 'silent',
    plugins: [uiFakes],
    tsconfig: path.join(root, 'web/tsconfig.json'),
  });
  const text = (ext: string): string => result.outputFiles.find((file) => file.path.endsWith(ext))?.text ?? '';
  bundle = { js: text('.js'), css: text('.css') };
});

/** Loads the page and boots the stand-in app on a layout (default layout when omitted). */
async function open(page: Page, layout?: unknown): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.route(`${ORIGIN}/**`, async (route) => {
    switch (new URL(route.request().url()).pathname) {
      case '/':
        return route.fulfill({ contentType: 'text/html', body: PAGE });
      case '/bundle.js':
        return route.fulfill({ contentType: 'text/javascript', body: bundle.js });
      case '/bundle.css':
        return route.fulfill({ contentType: 'text/css', body: bundle.css });
      case '/fixture.css':
        return route.fulfill({ contentType: 'text/css', body: FIXTURE_CSS });
      default:
        return route.fulfill({ status: 404, body: '' });
    }
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate((data) => HakDocWs.start(data), layout ?? null);
  return errors;
}

const box = async (page: Page, selector: string): Promise<{ x: number; y: number; width: number; height: number }> => {
  const rect = await page.locator(selector).first().boundingBox();
  if (!rect) throw new Error(`no box for ${selector}`);
  return rect;
};

/** A real mouse drag in steps, so the browser produces the full pointer (or drag-and-drop) sequence. */
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
  }
  // A second move on the target: drag-and-drop needs a `dragover` there before the drop.
  await page.mouse.move(to.x, to.y);
  await page.mouse.up();
}

const centre = (rect: { x: number; y: number; width: number; height: number }): { x: number; y: number } => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });

async function swipe(client: CDPSession, from: { x: number; y: number }, to: { x: number; y: number }, options: { steps?: number; pause?: number } = {}): Promise<void> {
  const steps = options.steps ?? 8;
  const pause = options.pause ?? 16;
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] });
  for (let i = 1; i <= steps; i++) {
    await new Promise((resolve) => setTimeout(resolve, pause));
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }],
    });
  }
  await new Promise((resolve) => setTimeout(resolve, pause));
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test.describe('tablet profile (wide window)', () => {
  test.skip(({ viewport }) => !viewport || viewport.width < 600, 'needs the wide viewport of the desktop project');

  test('boots with a docked left drawer, a tab row and the events in order', async ({ page }) => {
    const errors = await open(page);
    expect(await page.evaluate(() => document.body.className)).toContain('is-tablet');
    expect(await page.evaluate(() => HakDocWs.events.slice(0, 4))).toEqual(['layout-ready', 'active-leaf-change', 'file-open', 'layout-change']);
    await expect(page.locator('.workspace > .workspace-drawer.mod-left.is-pinned')).toBeVisible();
    await expect(page.locator('.workspace > .workspace-drawer.mod-right')).toBeHidden();
    await expect(page.locator('.workspace-drawer-backdrop')).toBeHidden();
    await expect(page.locator('.mobile-navbar')).toBeHidden();
    const drawer = await box(page, '.workspace-drawer.mod-left');
    const rootBox = await box(page, '.workspace-split.mod-root');
    expect(drawer.width).toBe(350);
    expect(rootBox.x).toBe(350);
    expect(rootBox.width).toBe(1440 - 350);
    expect((await box(page, '.workspace-tab-header-container')).height).toBe(40);
    await expect(page.locator('.workspace-tab-header.is-active.mod-active')).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test('clicking and the keyboard switch tabs; the close button closes', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(() => HakDocWs.openTabs(['Alpha', 'Beta', 'Gamma']));
    await page.locator('.workspace-tab-header[aria-label="Alpha"]').click();
    expect(await page.evaluate(() => HakDocWs.workspace.activeLeaf.getDisplayText())).toBe('Alpha');
    await expect(page.locator('.workspace-leaf.mod-active textarea')).toHaveValue('alpha text');
    // Activating a tab hands the keyboard to its view (the `focus` ephemeral-state key).
    await expect(page.locator('.workspace-leaf.mod-active textarea')).toBeFocused();
    await page.locator('.workspace-tab-header[aria-label="Beta"]').focus();
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => HakDocWs.workspace.activeLeaf.getDisplayText())).toBe('Beta');
    await page.locator('.workspace-tab-header[aria-label="Beta"] .workspace-tab-header-inner-close-button').click();
    expect(await page.evaluate(() => HakDocWs.tabTitles())).toEqual([['Alpha', 'Gamma']]);
    await page.locator('.workspace-tab-header-new-tab .clickable-icon').click();
    expect(await page.evaluate(() => HakDocWs.tabTitles())).toEqual([['Alpha', 'Gamma', 'New tab']]);
    await expect(page.locator('.workspace-leaf.mod-active .empty-state-title')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('dragging the divider resizes two panes and the sizes reach the layout file', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(async () => {
      await HakDocWs.openTabs(['Alpha']);
      const right = HakDocWs.workspace.getLeaf('split');
      await right.openFile(HakDocWs.fake.file('Beta.md'));
    });
    const tabs = page.locator('.workspace-split.mod-root > .workspace-tabs');
    await expect(tabs).toHaveCount(2);
    const before = [await tabs.nth(0).boundingBox(), await tabs.nth(1).boundingBox()];
    expect(before[0]?.width).toBeCloseTo(545, 0);
    expect(before[1]?.width).toBeCloseTo(545, 0);
    const handle = centre(await box(page, '.workspace-split.mod-root > .workspace-tabs:nth-of-type(2) > hr.workspace-leaf-resize-handle'));
    await drag(page, handle, { x: handle.x - 200, y: handle.y });
    const after = [await tabs.nth(0).boundingBox(), await tabs.nth(1).boundingBox()];
    expect(after[0]?.width).toBeCloseTo(345, 0);
    expect(after[1]?.width).toBeCloseTo(745, 0);
    const dims = await page.evaluate(() => HakDocWs.workspace.rootSplit.children.map((child: any) => child.dimension));
    expect(dims[0]).toBeCloseTo(31.65, 1);
    expect(dims[0] + dims[1]).toBeCloseTo(100, 1);
    // A pane cannot be dragged away to nothing.
    await drag(page, { x: handle.x - 200, y: handle.y }, { x: handle.x - 900, y: handle.y });
    expect((await tabs.nth(0).boundingBox())?.width).toBeCloseTo(120, 0);
    await page.waitForTimeout(1200);
    const saved = await page.evaluate(() => JSON.parse(HakDocWs.fake.disk.get('.obsidian/workspace-mobile.json')));
    expect(saved.main.children.map((child: any) => typeof child.dimension)).toEqual(['number', 'number']);
    expect(saved.main.children[0].dimension).toBeLessThan(15);
    expect(await page.evaluate(() => document.body.classList.contains('is-grabbing'))).toBe(false);
    expect(errors).toEqual([]);
  });

  test('a horizontal split resizes along the other axis', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(async () => {
      await HakDocWs.openTabs(['Alpha']);
      const below = HakDocWs.workspace.getLeaf('split', 'horizontal');
      await below.openFile(HakDocWs.fake.file('Beta.md'));
    });
    const tabs = page.locator('.workspace-split.mod-root > .workspace-split.mod-horizontal > .workspace-tabs');
    await expect(tabs).toHaveCount(2);
    const top = await tabs.nth(0).boundingBox();
    const handle = centre(await box(page, '.workspace-split.mod-horizontal > .workspace-tabs:nth-of-type(2) > hr.workspace-leaf-resize-handle'));
    await drag(page, handle, { x: handle.x, y: handle.y + 150 });
    expect((await tabs.nth(0).boundingBox())?.height).toBeCloseTo((top?.height ?? 0) + 150, 0);
    expect(errors).toEqual([]);
  });

  test('dragging the edge of a docked drawer resizes it; toggling collapses it', async ({ page }) => {
    const errors = await open(page);
    const handle = centre(await box(page, '.workspace-drawer.mod-left > hr.workspace-leaf-resize-handle'));
    await drag(page, handle, { x: handle.x + 90, y: handle.y });
    expect((await box(page, '.workspace-drawer.mod-left')).width).toBe(440);
    expect((await box(page, '.workspace-split.mod-root')).x).toBe(440);
    expect(await page.evaluate(() => HakDocWs.workspace.leftSplit.pinnedSize)).toBe(440);
    // Clamped: it cannot grow past the limit or shrink to nothing.
    await drag(page, { x: handle.x + 90, y: handle.y }, { x: 1300, y: handle.y });
    expect((await box(page, '.workspace-drawer.mod-left')).width).toBe(700);
    await drag(page, { x: 700, y: handle.y }, { x: 20, y: handle.y });
    expect((await box(page, '.workspace-drawer.mod-left')).width).toBe(200);

    await page.locator('.sidebar-toggle-button.mod-left').first().click();
    await expect(page.locator('.workspace-drawer.mod-left')).toBeHidden();
    expect((await box(page, '.workspace-split.mod-root')).width).toBe(1440);
    expect(await page.evaluate(() => HakDocWs.workspace.containerEl.className)).toBe('workspace');
    await page.locator('.sidebar-toggle-button.mod-left').first().click();
    await expect(page.locator('.workspace-drawer.mod-left')).toBeVisible();
    expect((await box(page, '.workspace-drawer.mod-left')).width).toBe(200);
    expect(errors).toEqual([]);
  });

  test('an unpinned drawer floats over the content and closes from the scrim', async ({ page }) => {
    const errors = await open(page);
    await page.locator('.workspace-drawer.mod-left .workspace-drawer-header-icon.mod-pin').click();
    await expect(page.locator('.workspace-drawer.mod-left')).not.toHaveClass(/is-pinned/);
    expect((await box(page, '.workspace-split.mod-root')).x).toBe(0);
    await expect(page.locator('.workspace-drawer-backdrop')).toBeVisible();
    await page.mouse.click(900, 400);
    await expect(page.locator('.workspace-drawer.mod-left')).toBeHidden();
    await expect(page.locator('.workspace-drawer-backdrop')).toBeHidden();
    expect(errors).toEqual([]);
  });

  test('dragging a tab reorders it within the row', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(() => HakDocWs.openTabs(['Alpha', 'Beta', 'Gamma']));
    expect(await page.evaluate(() => HakDocWs.tabTitles())).toEqual([['Alpha', 'Beta', 'Gamma']]);
    const alpha = await box(page, '.workspace-tab-header[aria-label="Alpha"]');
    const gamma = await box(page, '.workspace-tab-header[aria-label="Gamma"]');
    // Dropped on the right half of the last tab: goes to the end.
    await drag(page, centre(alpha), { x: gamma.x + gamma.width * 0.8, y: gamma.y + gamma.height / 2 });
    expect(await page.evaluate(() => HakDocWs.tabTitles())).toEqual([['Beta', 'Gamma', 'Alpha']]);
    expect(await page.evaluate(() => HakDocWs.workspace.activeLeaf.getDisplayText())).toBe('Alpha');
    const beta = await box(page, '.workspace-tab-header[aria-label="Beta"]');
    const moved = await box(page, '.workspace-tab-header[aria-label="Alpha"]');
    // Dropped on the left half of the first tab: goes to the front.
    await drag(page, centre(moved), { x: beta.x + beta.width * 0.2, y: beta.y + beta.height / 2 });
    expect(await page.evaluate(() => HakDocWs.tabTitles())).toEqual([['Alpha', 'Beta', 'Gamma']]);
    await expect(page.locator('.workspace-drop-overlay')).toHaveCount(0);
    expect(await page.evaluate(() => document.body.classList.contains('is-grabbing'))).toBe(false);
    expect(await page.evaluate(() => HakDocWs.app.dragManager.draggable)).toBeNull();
    expect(errors).toEqual([]);
  });

  test('dropping a tab on the edge of a pane splits it; dropping it on another tab row merges again', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(() => HakDocWs.openTabs(['Alpha', 'Beta', 'Gamma']));
    const pane = await box(page, '.workspace-tabs .workspace-tab-container');
    const beta = await box(page, '.workspace-tab-header[aria-label="Beta"]');
    // Right edge of the pane: a new pane to the right.
    await drag(page, centre(beta), { x: pane.x + pane.width - 40, y: pane.y + pane.height / 2 });
    expect(await page.evaluate(() => HakDocWs.tree())).toEqual({ vertical: [{ tabs: ['Alpha', 'Gamma'] }, { tabs: ['Beta'] }] });
    const groups = page.locator('.workspace-split.mod-root > .workspace-tabs');
    await expect(groups).toHaveCount(2);
    expect((await groups.nth(1).boundingBox())?.width).toBeCloseTo(545, 0);
    await expect(page.locator('.workspace-leaf.mod-active textarea')).toHaveValue('beta text');

    // Bottom edge of the right pane: a pane below it, inside a new horizontal split.
    const gamma = await box(page, '.workspace-tab-header[aria-label="Gamma"]');
    const rightPane = await groups.nth(1).locator('.workspace-tab-container').boundingBox();
    if (!rightPane) throw new Error('no right pane');
    await drag(page, centre(gamma), { x: rightPane.x + rightPane.width / 2, y: rightPane.y + rightPane.height - 30 });
    expect(await page.evaluate(() => HakDocWs.tree())).toEqual({ vertical: [{ tabs: ['Alpha'] }, { horizontal: [{ tabs: ['Beta'] }, { tabs: ['Gamma'] }] }] });

    // Onto the tab row of the first pane: joins that group, and the emptied pane and split go away.
    const alpha = await box(page, '.workspace-tab-header[aria-label="Alpha"]');
    const gammaNow = await box(page, '.workspace-tab-header[aria-label="Gamma"]');
    await drag(page, centre(gammaNow), { x: alpha.x + alpha.width + 60, y: alpha.y + alpha.height / 2 });
    expect(await page.evaluate(() => HakDocWs.tree())).toEqual({ vertical: [{ tabs: ['Alpha', 'Gamma'] }, { tabs: ['Beta'] }] });
    // Into the middle of the other pane: becomes a tab there.
    const betaPane = await groups.nth(1).locator('.workspace-tab-container').boundingBox();
    if (!betaPane) throw new Error('no pane');
    await drag(page, centre(await box(page, '.workspace-tab-header[aria-label="Alpha"]')), centre(betaPane));
    expect(await page.evaluate(() => HakDocWs.tree())).toEqual({ vertical: [{ tabs: ['Gamma'] }, { tabs: ['Beta', 'Alpha'] }] });
    await expect(page.locator('.workspace-drop-overlay')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('switching to the phone profile and back keeps the leaves, their views and unsaved text', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(async () => {
      await HakDocWs.openTabs(['Alpha']);
      const right = HakDocWs.workspace.getLeaf('split');
      await right.openFile(HakDocWs.fake.file('Beta.md'));
      (window as any).viewsBefore = [];
      HakDocWs.workspace.iterateRootLeaves((leaf: any) => (window as any).viewsBefore.push(leaf.view));
    });
    await page.locator('.workspace-leaf.mod-active textarea').fill('typed and not saved yet');
    const layoutBefore = await page.evaluate(() => JSON.stringify(HakDocWs.workspace.getLayout()));

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('body')).toHaveClass(/is-phone/);
    await expect(page.locator('.mobile-navbar')).toBeVisible();
    await expect(page.locator('.workspace-drawer.mod-left')).toBeHidden();
    await expect(page.locator('.workspace-tabs:visible')).toHaveCount(1);
    await expect(page.locator('.workspace-tabs.mod-visible textarea')).toHaveValue('typed and not saved yet');
    expect((await box(page, '.workspace-tabs.mod-visible')).width).toBe(390);
    expect(await page.evaluate(() => JSON.stringify(HakDocWs.workspace.getLayout()))).toBe(layoutBefore);

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator('body')).toHaveClass(/is-tablet/);
    await expect(page.locator('.workspace-drawer.mod-left.is-pinned')).toBeVisible();
    await expect(page.locator('.workspace-tabs:visible')).toHaveCount(2);
    await expect(page.locator('.mobile-navbar')).toBeHidden();
    await expect(page.locator('.workspace-leaf.mod-active textarea')).toHaveValue('typed and not saved yet');
    const same = await page.evaluate(() => {
      const now: unknown[] = [];
      HakDocWs.workspace.iterateRootLeaves((leaf: any) => now.push(leaf.view));
      return now.length === 2 && now.every((view, i) => view === (window as any).viewsBefore[i]);
    });
    expect(same).toBe(true);
    expect(errors).toEqual([]);
  });

  test('keyboard: the sidebar toggle and a ribbon button answer Enter and Space', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(() => {
      (window as any).ribbonClicks = 0;
      HakDocWs.workspace.leftRibbon.addRibbonItemButton('probe:Count', 'lucide-star', 'Count', () => ((window as any).ribbonClicks += 1));
    });
    await page.locator('.side-dock-ribbon-action[aria-label="Count"]').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    expect(await page.evaluate(() => (window as any).ribbonClicks)).toBe(2);
    await page.locator('.sidebar-toggle-button.mod-right').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.workspace-drawer.mod-right')).toBeVisible();
    await expect(page.locator('.sidebar-toggle-button.mod-right')).toHaveAttribute('aria-expanded', 'true');
    expect(errors).toEqual([]);
  });
});

test.describe('phone profile (narrow touch screen)', () => {
  test.skip(({ viewport }) => !viewport || viewport.width >= 600, 'needs the phone project');

  const LAYOUT = {
    main: {
      id: 'aaaaaaaaaaaaaaa0',
      type: 'split',
      direction: 'vertical',
      children: [
        {
          id: 'aaaaaaaaaaaaaaa1',
          type: 'tabs',
          children: [
            { id: 'aaaaaaaaaaaaaaa2', type: 'leaf', state: { type: 'note', state: { file: 'Alpha.md' }, title: 'Alpha' } },
            { id: 'aaaaaaaaaaaaaaa3', type: 'leaf', state: { type: 'note', state: { file: 'Beta.md' }, title: 'Beta' } },
          ],
        },
        {
          // A split inside the split, as a wide screen leaves it behind in the shared layout file.
          id: 'aaaaaaaaaaaaaaa6',
          type: 'split',
          direction: 'horizontal',
          children: [
            { id: 'aaaaaaaaaaaaaaa4', type: 'tabs', children: [{ id: 'aaaaaaaaaaaaaaa5', type: 'leaf', state: { type: 'note', state: { file: 'Gamma.md' }, title: 'Gamma' } }] },
            { id: 'aaaaaaaaaaaaaaa7', type: 'tabs', children: [{ id: 'aaaaaaaaaaaaaaa8', type: 'leaf', state: { type: 'note', state: { file: 'Welcome.md' }, title: 'Welcome' } }] },
          ],
        },
      ],
    },
    left: { id: 'bbbbbbbbbbbbbbb0', type: 'mobile-drawer', children: [{ id: 'bbbbbbbbbbbbbbb1', type: 'leaf', state: { type: 'pane', state: {}, title: 'Pane' } }], currentTab: 0, pinned: true },
    right: { id: 'ccccccccccccccc0', type: 'mobile-drawer', children: [{ id: 'ccccccccccccccc1', type: 'leaf', state: { type: 'pane', state: {}, title: 'Pane' } }], currentTab: 0 },
    active: 'aaaaaaaaaaaaaaa2',
  };

  test('boots with one visible leaf, closed drawers and the navigation bar', async ({ page }) => {
    const errors = await open(page, LAYOUT);
    const width = page.viewportSize()?.width ?? 0;
    await expect(page.locator('body')).toHaveClass(/is-phone/);
    await expect(page.locator('.workspace-drawer.mod-left')).toBeHidden();
    await expect(page.locator('.workspace-drawer.mod-right')).toBeHidden();
    // A layout written on a wide screen has a split; the phone shows the active group only.
    await expect(page.locator('.workspace-tabs:visible')).toHaveCount(1);
    await expect(page.locator('.workspace-leaf:visible')).toHaveCount(1);
    await expect(page.locator('.workspace-leaf:visible textarea')).toHaveValue('alpha text');
    expect((await box(page, '.workspace-tabs.mod-visible')).width).toBe(width);
    expect((await box(page, '.workspace-tabs.mod-visible .workspace-tab-header-container')).height).toBe(0);
    await expect(page.locator('.mobile-navbar')).toBeVisible();
    await expect(page.locator('.mobile-navbar-tabs-number')).toHaveText('4');
    expect((await box(page, '.workspace-tabs.mod-visible')).height).toBeGreaterThan(600);
    // Views that are not on screen were not built.
    expect(await page.evaluate(() => ['aaaaaaaaaaaaaaa3', 'bbbbbbbbbbbbbbb1'].map((id) => HakDocWs.workspace.getLeafById(id).isDeferred))).toEqual([true, true]);
    for (const selector of ['.mobile-navbar-action-back > .clickable-icon', '.mobile-navbar-action-menu > .clickable-icon']) {
      const rect = await box(page, selector);
      expect(rect.height).toBeGreaterThanOrEqual(44);
      expect(rect.width).toBeGreaterThanOrEqual(44);
    }
    expect(errors).toEqual([]);
  });

  test('a swipe from the left edge pulls the left drawer in; a swipe back pushes it out', async ({ page }) => {
    const errors = await open(page, LAYOUT);
    const client = await page.context().newCDPSession(page);
    const size = page.viewportSize() as { width: number; height: number };
    const y = size.height / 2;

    await swipe(client, { x: 6, y }, { x: 260, y });
    await expect(page.locator('.workspace-drawer.mod-left')).toBeVisible();
    expect(await page.evaluate(() => HakDocWs.workspace.containerEl.className)).toBe('workspace is-left-sidedock-open is-primary-sidedock-open');
    await expect(page.locator('.workspace-drawer-backdrop')).toBeVisible();
    await page.waitForTimeout(250);
    const drawer = await box(page, '.workspace-drawer.mod-left');
    expect(drawer.x).toBe(0);
    expect(drawer.width).toBeLessThan(size.width);
    // The drawer's pane was deferred until now.
    await expect(page.locator('.workspace-drawer.mod-left .pane-content')).toBeVisible();
    expect(await page.evaluate(() => HakDocWs.workspace.leftSplit.containerEl.style.transform)).toBe('');

    await swipe(client, { x: 250, y }, { x: 20, y });
    await expect(page.locator('.workspace-drawer.mod-left')).toBeHidden();
    await expect(page.locator('.workspace-drawer-backdrop')).toBeHidden();
    expect(await page.evaluate(() => HakDocWs.workspace.containerEl.className)).toBe('workspace');
    expect(errors).toEqual([]);
  });

  test('the drawer follows the finger and settles by distance', async ({ page }) => {
    const errors = await open(page, LAYOUT);
    const client = await page.context().newCDPSession(page);
    const size = page.viewportSize() as { width: number; height: number };
    const y = size.height / 2;

    // Half-way through the gesture the drawer is partly on screen and tracks the touch.
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 6, y }] });
    for (const x of [30, 60, 90, 120]) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    const mid = await page.evaluate(() => {
      const el = HakDocWs.workspace.leftSplit.containerEl as HTMLElement;
      const rect = el.getBoundingClientRect();
      return { right: rect.right, width: rect.width, swiping: el.classList.contains('is-swiping') };
    });
    expect(mid.swiping).toBe(true);
    expect(mid.right).toBeGreaterThan(90);
    expect(mid.right).toBeLessThan(mid.width);
    // Released slowly before the half-way point: it goes back.
    await page.waitForTimeout(300);
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 121, y }] });
    await page.waitForTimeout(100);
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page.locator('.workspace-drawer.mod-left')).toBeHidden();
    expect(await page.evaluate(() => HakDocWs.workspace.leftSplit.collapsed)).toBe(true);
    await expect(page.locator('.workspace-drawer-backdrop')).toBeHidden();

    // A vertical move from the same edge is a scroll, not a swipe.
    await swipe(client, { x: 6, y: 200 }, { x: 30, y: 600 });
    expect(await page.evaluate(() => HakDocWs.workspace.leftSplit.collapsed)).toBe(true);
    // A swipe that starts in the middle of the screen opens nothing.
    await swipe(client, { x: 150, y }, { x: 350, y });
    expect(await page.evaluate(() => HakDocWs.workspace.leftSplit.collapsed)).toBe(true);
    expect(errors).toEqual([]);
  });

  test('the right drawer opens from the right edge and closes from the scrim', async ({ page }) => {
    const errors = await open(page, LAYOUT);
    const client = await page.context().newCDPSession(page);
    const size = page.viewportSize() as { width: number; height: number };
    const y = size.height / 2;
    await swipe(client, { x: size.width - 5, y }, { x: size.width - 250, y });
    await expect(page.locator('.workspace-drawer.mod-right')).toBeVisible();
    expect(await page.evaluate(() => HakDocWs.workspace.containerEl.className)).toBe('workspace is-right-sidedock-open is-secondary-sidedock-open');
    await page.waitForTimeout(250);
    const drawer = await box(page, '.workspace-drawer.mod-right');
    expect(Math.round(drawer.x + drawer.width)).toBe(size.width);
    await page.touchscreen.tap(30, y);
    await expect(page.locator('.workspace-drawer.mod-right')).toBeHidden();
    expect(await page.evaluate(() => HakDocWs.workspace.rightSplit.collapsed)).toBe(true);
    expect(errors).toEqual([]);
  });

  test('an element marked data-ignore-swipe does not start a swipe', async ({ page }) => {
    const errors = await open(page, LAYOUT);
    const client = await page.context().newCDPSession(page);
    await page.evaluate(() => {
      const el = document.createElement('div');
      el.setAttribute('data-ignore-swipe', '');
      el.style.cssText = 'position:absolute;left:0;top:300px;width:40px;height:80px;z-index:8;background:rgba(255,0,0,.2)';
      HakDocWs.workspace.containerEl.appendChild(el);
    });
    await swipe(client, { x: 6, y: 340 }, { x: 260, y: 340 });
    expect(await page.evaluate(() => HakDocWs.workspace.leftSplit.collapsed)).toBe(true);
    await swipe(client, { x: 6, y: 500 }, { x: 260, y: 500 });
    expect(await page.evaluate(() => HakDocWs.workspace.leftSplit.collapsed)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('the navigation bar opens a new tab and the tab switcher', async ({ page }) => {
    const errors = await open(page, LAYOUT);
    await page.locator('.mobile-navbar-action-new-tab > .clickable-icon').tap();
    await expect(page.locator('.mobile-navbar-tabs-number')).toHaveText('5');
    await expect(page.locator('.workspace-leaf:visible .empty-state-title')).toBeVisible();

    await page.locator('.mobile-navbar-action-tabs > .clickable-icon').tap();
    await expect(page.locator('body > .mobile-tab-switcher')).toBeVisible();
    await expect(page.locator('.mobile-tab')).toHaveCount(5);
    await expect(page.locator('.mobile-tab.is-active .mobile-tab-title')).toHaveText('New tab');
    // A tab of the group that is not on screen: picking it brings its group forward.
    await page.locator('.mobile-tab', { hasText: 'Gamma' }).tap();
    await expect(page.locator('.mobile-tab-switcher')).toHaveCount(0);
    await expect(page.locator('.workspace-tabs:visible')).toHaveCount(1);
    await expect(page.locator('.workspace-leaf:visible textarea')).toHaveValue('gamma text');
    const size = page.viewportSize() as { width: number; height: number };
    const visible = await box(page, '.workspace-tabs.mod-visible');
    // The group inside the nested split fills the screen; its hidden sibling takes no room.
    expect(visible.width).toBe(size.width);
    expect(visible.height).toBeGreaterThan(size.height - 120);

    await page.locator('.mobile-navbar-action-tabs > .clickable-icon').tap();
    await page.locator('.mobile-tab', { hasText: 'Beta' }).locator('.close-button').tap();
    await expect(page.locator('.mobile-tab')).toHaveCount(4);
    await page.locator('.mobile-tab-switcher-menu-button', { hasText: 'Done' }).tap();
    await expect(page.locator('.mobile-tab-switcher')).toHaveCount(0);
    await expect(page.locator('.mobile-navbar-tabs-number')).toHaveText('4');
    expect(errors).toEqual([]);
  });

  test('the back button of the navigation bar walks the history of the visible tab', async ({ page }) => {
    const errors = await open(page, LAYOUT);
    await expect(page.locator('.mobile-navbar-action-back > .clickable-icon')).toHaveAttribute('aria-disabled', 'true');
    await page.evaluate(() => HakDocWs.workspace.activeLeaf.openFile(HakDocWs.fake.file('Welcome.md')));
    await expect(page.locator('.workspace-leaf:visible textarea')).toHaveValue('welcome text');
    await expect(page.locator('.mobile-navbar-action-back > .clickable-icon')).toHaveAttribute('aria-disabled', 'false');
    await page.locator('.mobile-navbar-action-back > .clickable-icon').tap();
    await expect(page.locator('.workspace-leaf:visible textarea')).toHaveValue('alpha text');
    await page.locator('.mobile-navbar-action-forward > .clickable-icon').tap();
    await expect(page.locator('.workspace-leaf:visible textarea')).toHaveValue('welcome text');
    expect(errors).toEqual([]);
  });
});
