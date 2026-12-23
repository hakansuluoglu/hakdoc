// End-to-end proof for the plugin host: the real `App`, boot sequence, loader, commands, hotkeys,
// custom CSS and settings modal run in a real browser against the real server, with small fakes for
// the parts the other owners build (vault, workspace, registries, the ui/ classes). A real-shaped
// plugin (`fixtures/plugin-host/`: a CommonJS bundle in the form esbuild emits, with `styles.css`
// and `data.json`) is installed into the server's vault and records what it sees while it loads.
//
// The app shell that Vite builds cannot boot on this branch (compose.ts is a placeholder), so the
// spec bundles what it needs itself and serves it from a page on the server's own origin; every
// `/api` request therefore reaches the real server, and the change feed is the real WebSocket.
// Registry requests go through the server's request proxy to a stub started by this spec.
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { build, type Plugin as EsbuildPlugin } from 'esbuild';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixtureDir = path.join(root, 'test/e2e/fixtures/plugin-host');
const PLUGIN_ID = 'hakdoc-probe';
const PLUGIN_DIR = `.obsidian/plugins/${PLUGIN_ID}`;
const PAGE_PATH = '/plugin-host-e2e.html';
const CLIENT_HEADER = { 'X-Hakdoc-Client': 'plugin-host-e2e' };

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const app: any;
declare const HakDocHost: any;

// The page is served by request interception, which Chrome places outside the local address space;
// its WebSocket to the loopback server would then be refused by the local-network-access check.
test.use({ launchOptions: { args: ['--disable-features=LocalNetworkAccessChecks'] } });

let bundle: { js: string; css: string };
let registry: http.Server;
let registryUrl: string;
const registryRequests: string[] = [];

// The ui/ and markdown/ classes are skeletons on this branch; the bundle gets the test stand-ins.
const fakeUi: EsbuildPlugin = {
  name: 'fake-ui',
  setup(pluginBuild) {
    const target = path.join(root, 'web/src/obsidian/plugin/testing/fake-ui.ts');
    pluginBuild.onResolve({ filter: /(^|\/)(ui\/(modal|setting|notice)|markdown\/renderer)$/ }, (args) => (args.importer.endsWith('fake-ui.ts') ? undefined : { path: target }));
  },
};

const ENTRY = `
import { installHostGlobals } from './web/src/obsidian/base/globals/host';
import { boot } from './web/src/boot';
import { registerBuiltins } from './web/src/obsidian/plugin/builtins';
import { createPluginRequire, registerPluginModules } from './web/src/obsidian/plugin/module-registry';
import { Plugin } from './web/src/obsidian/plugin/plugin';
import { evaluatePlugin } from './web/src/obsidian/plugin/plugin-loader';
import { ApiAdapter, createFakeParts } from './web/src/obsidian/plugin/testing/fakes';
import { SettingModal } from './web/src/settings/setting-modal';
import * as autocomplete from '@codemirror/autocomplete';
import * as collab from '@codemirror/collab';
import * as commands from '@codemirror/commands';
import * as language from '@codemirror/language';
import * as lint from '@codemirror/lint';
import * as search from '@codemirror/search';
import * as state from '@codemirror/state';
import * as view from '@codemirror/view';
import * as lezerCommon from '@lezer/common';
import * as lezerHighlight from '@lezer/highlight';
import * as lezerLr from '@lezer/lr';
import CodeMirror from 'codemirror';

installHostGlobals(window);
// The real composition registers the editor's own CodeMirror instances here, and the editor owner
// publishes the CodeMirror 5 mode registry that Templater dereferences while its module evaluates.
registerPluginModules({
  '@codemirror/autocomplete': autocomplete, '@codemirror/collab': collab, '@codemirror/commands': commands,
  '@codemirror/language': language, '@codemirror/lint': lint, '@codemirror/search': search,
  '@codemirror/state': state, '@codemirror/view': view,
  '@lezer/common': lezerCommon, '@lezer/highlight': lezerHighlight, '@lezer/lr': lezerLr,
});
window.CodeMirror = CodeMirror;
export { createPluginRequire, evaluatePlugin, Plugin };
export const booted = boot(createFakeParts({ Adapter: ApiAdapter, SettingModal, builtins: { plugin: registerBuiltins } }));
booted.catch(() => {});
`;

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>HakDoc plugin host</title><link rel="stylesheet" href="/plugin-host-e2e.css"></head><body><script src="/plugin-host-e2e.js"></script></body></html>`;

const REGISTRY_PLUGIN = { id: 'stub-hello', name: 'Stub Hello', author: 'Stub Author', description: 'Installed from the local stub registry.', repo: 'stub/hello' };
const REGISTRY_MAIN = `const obsidian = require('obsidian');
module.exports = class StubHello extends obsidian.Plugin {
  onload() { window.__stubHello = { loaded: true, id: this.manifest.id, version: this.manifest.version }; }
  onunload() { window.__stubHello.loaded = false; }
  onUserEnable() { window.__stubHello.userEnabled = true; }
};
//# sourceMappingURL=data:application/json;base64,e30=
`;

function registryFiles(): Record<string, string> {
  const manifest = JSON.stringify({ id: 'stub-hello', name: 'Stub Hello', version: '2.0.0', minAppVersion: '1.0.0', author: 'Stub Author', description: 'Installed from the local stub registry.' });
  const desktopManifest = JSON.stringify({ id: 'stub-desktop', name: 'Stub Desktop', version: '1.0.0', minAppVersion: '1.0.0', author: 'Stub Author', description: 'Needs Node.', isDesktopOnly: true });
  return {
    '/obsidianmd/obsidian-releases/HEAD/community-plugins.json': JSON.stringify([
      REGISTRY_PLUGIN,
      { id: 'stub-desktop', name: 'Stub Desktop', author: 'Stub Author', description: 'Needs Node.', repo: 'stub/desktop' },
    ]),
    '/obsidianmd/obsidian-releases/HEAD/community-plugin-stats.json': JSON.stringify({ 'stub-hello': { downloads: 1234, updated: 1700000000000 } }),
    '/obsidianmd/obsidian-releases/HEAD/community-plugin-deprecation.json': '{}',
    '/stub/hello/HEAD/manifest.json': manifest,
    '/stub/hello/HEAD/README.md': '# Stub Hello\n\nThe description from the stub README.',
    '/stub/hello/releases/download/2.0.0/manifest.json': manifest,
    '/stub/hello/releases/download/2.0.0/main.js': REGISTRY_MAIN,
    '/stub/hello/releases/download/2.0.0/styles.css': '.stub-hello { color: rgb(4, 5, 6); }',
    '/stub/desktop/HEAD/manifest.json': desktopManifest,
    '/stub/desktop/HEAD/README.md': 'Desktop only.',
  };
}

async function putFile(request: APIRequestContext, vaultPath: string, data: string | Buffer, mtime?: number): Promise<void> {
  const query = new URLSearchParams({ path: vaultPath });
  if (mtime !== undefined) query.set('mtime', String(mtime));
  const response = await request.put(`/api/fs/file?${query}`, { data, headers: { ...CLIENT_HEADER, 'Content-Type': 'application/octet-stream' } });
  expect(response.ok(), `PUT ${vaultPath}`).toBe(true);
}

async function readVaultFile(request: APIRequestContext, vaultPath: string): Promise<string | null> {
  const response = await request.get(`/api/fs/file?path=${encodeURIComponent(vaultPath)}`);
  return response.ok() ? response.text() : null;
}

async function removeFolder(request: APIRequestContext, vaultPath: string): Promise<void> {
  await request.post('/api/fs/rmdir', { data: { path: vaultPath, recursive: true }, headers: CLIENT_HEADER });
}

test.beforeAll(async () => {
  const result = await build({
    stdin: { contents: ENTRY, resolveDir: root, loader: 'ts' },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'HakDocHost',
    target: 'es2022',
    outdir: 'out',
    logLevel: 'silent',
    plugins: [fakeUi],
    alias: { '@shared': path.join(root, 'shared'), '@obsidian': path.join(root, 'web/src/obsidian') },
    define: { 'import.meta.env': '{}' },
    tsconfigRaw: { compilerOptions: { useDefineForClassFields: false } },
  });
  const text = (ext: string): string => result.outputFiles.find((file) => file.path.endsWith(ext))?.text ?? '';
  bundle = { js: text('.js'), css: text('.css') };

  const files = registryFiles();
  registry = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://stub').pathname;
    registryRequests.push(`${req.method} ${pathname}`);
    const body = files[pathname];
    if (body === undefined) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(body);
  });
  await new Promise<void>((resolve) => registry.listen(0, '127.0.0.1', resolve));
  registryUrl = `http://127.0.0.1:${(registry.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  if (registry) await new Promise((resolve) => registry.close(resolve));
});

interface OpenOptions {
  enabled?: string[];
  /** Restricted-mode switch of this browser profile; `null` leaves it undecided. */
  pluginsAllowed?: boolean | null;
  query?: string;
}

/** Puts the fixture plugin into the vault and opens the page; resolves once the app has booted. */
async function openApp(page: Page, request: APIRequestContext, options: OpenOptions = {}): Promise<string[]> {
  for (const name of ['manifest.json', 'main.js', 'styles.css', 'data.json']) {
    await putFile(request, `${PLUGIN_DIR}/${name}`, await readFile(path.join(fixtureDir, name)));
  }
  await putFile(request, '.obsidian/community-plugins.json', JSON.stringify(options.enabled ?? [PLUGIN_ID]));
  const { appId } = await (await request.get('/api/health')).json();
  expect(appId).toMatch(/^[0-9a-f]{16}$/);

  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    // Chrome logs every 404 (a data file that does not exist yet); the fixture requires one
    // deprecated package on purpose, which the loader reports once per load.
    if (text.startsWith('Failed to load resource') || text.includes('requires the deprecated package "@codemirror/rangeset"')) return;
    errors.push(`console.error: ${text}`);
  });
  await page.route(`**${PAGE_PATH}*`, (route) => route.fulfill({ contentType: 'text/html', body: PAGE }));
  await page.route('**/plugin-host-e2e.js', (route) => route.fulfill({ contentType: 'text/javascript', body: bundle.js }));
  await page.route('**/plugin-host-e2e.css', (route) => route.fulfill({ contentType: 'text/css', body: bundle.css }));
  const allowed = options.pluginsAllowed === undefined ? true : options.pluginsAllowed;
  await page.addInitScript(
    ({ key, value, endpoints }) => {
      // Only on the first document of this context: a reload keeps what the app stored meanwhile.
      if (sessionStorage.getItem('e2e-seeded')) return;
      sessionStorage.setItem('e2e-seeded', '1');
      if (value !== null) localStorage.setItem(key, String(value));
      localStorage.setItem('hakdoc-registry-endpoints', JSON.stringify(endpoints));
    },
    { key: `enable-plugin-${appId}`, value: allowed, endpoints: { raw: registryUrl, github: registryUrl } },
  );
  await page.goto(`${PAGE_PATH}${options.query ?? ''}`);
  await page.evaluate(async () => {
    await HakDocHost.booted;
    await app.workspace.layoutReadyCallbacksDone;
  });
  return errors;
}

test.describe('cold start', () => {
  test('the wrapper, require and the boot invariants as a real plugin sees them', async ({ page, request }) => {
    const errors = await openApp(page, request);
    const probe = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).__probe)));
    const { appId } = await (await request.get('/api/health')).json();

    // plugin-loader §9 item 1: the wrapper.
    expect(probe.module.argumentCount).toBe(3);
    expect(probe.module.moduleKeys).toEqual(['exports']);
    expect(probe.module.sameExports).toBe(true);
    expect(probe.module.thisIsWindow).toBe(true);
    expect(probe.module.currentScript).toBeNull();
    // `new Error` sits on line 31 of the fixture's main.js; the frame must name that very line.
    const mainJs = await readFile(path.join(fixtureDir, 'main.js'), 'utf8');
    const line = mainJs.split('\n').findIndex((text) => text.includes('new Error("probe")')) + 1;
    expect(probe.module.stack).toContain(`plugin:${PLUGIN_ID}:${line}:`);
    expect(probe.module.bareApp).toBe(true);
    expect(probe.module.filesAtEvaluation).toBe(0);

    // §9 items 2 and 17: require.
    expect(probe.module.requires).toMatchObject({
      obsidianTwice: true,
      obsidianHasDefault: false,
      obsidianIsPlain: true,
      textIsState: true,
      rangesetIsState: true,
      stateHasFacet: true,
      viewHasEditorView: true,
      fsIsUndefined: true,
      electronIsUndefined: true,
      unknownIsUndefined: true,
      windowRequire: 'undefined',
      process: 'undefined',
      momentIsGlobal: true,
      noticeIsGlobal: true,
      requestUrlIsGlobal: true,
    });
    expect(probe.module.requires.obsidianKeys).toBeGreaterThanOrEqual(150);

    // §9 item 3 and §3.4: the default export wins over other named exports; constructed with (app, manifest).
    expect(probe.constructed).toEqual({ inTable: false, loading: PLUGIN_ID, dir: PLUGIN_DIR, isPlugin: true });

    // §9 item 4 and seams §2.3, phase 5.
    expect(probe.onload).toMatchObject({
      windowApp: true,
      self: true,
      loading: PLUGIN_ID,
      enabledHas: true,
      loaded: true,
      layoutReady: false,
      files: 0,
      rootChildren: 0,
      missingFile: null,
      splits: [null, null, null, null, null],
      queueIsArray: true,
      ribbon: true,
      leaves: 0,
      suggests: 4,
      fileCache: null,
      resolvedLinks: 0,
      themeElInHead: true,
      ownStyle: false,
      config: true,
      settings: { greeting: 'from data.json', count: 1 },
      isMobile: true,
      platform: { isMobile: true, isMobileApp: true, isDesktop: false, isDesktopApp: false },
      adapterIsFileSystemAdapter: false,
      appId,
      shellMounted: true,
      apiVersion: '1.15.1',
    });
    expect(probe.onload.bodyClasses).toEqual(
      expect.arrayContaining(['obsidian-app', 'is-mobile', 'show-inline-title', 'is-floating-nav', 'auto-full-screen', 'show-ribbon', 'show-view-header']),
    );
    expect(probe.onload.bodyClasses.filter((cls: string) => cls === 'theme-dark' || cls === 'theme-light').length).toBe(1);

    // Phase 6 and 8: `create` for existing files comes before the layout is ready and after the
    // stylesheet went in; the layout-ready event precedes the callbacks, which run in order.
    const creates = probe.events.filter((entry: string) => entry.startsWith('create:'));
    expect(creates.length).toBeGreaterThan(3);
    expect(new Set(creates)).toEqual(new Set(['create:false:true:true']));
    expect(probe.events.slice(creates.length)).toEqual(['layout-ready-event', 'callback-1', 'callback-2']);
    expect(probe.layoutReady).toEqual({ ready: true, files: creates.length, root: true, activeLeaf: true, ownStyle: true, nestedRunsSynchronously: true });
    expect(probe.userEnables).toBe(0);

    // What the registrations left behind.
    const state = await page.evaluate((id) => {
      const plugin = app.plugins.plugins[id];
      const styles = Array.from(document.head.querySelectorAll('style'));
      const own = styles.find((el) => el.textContent!.includes('hakdoc-probe-view'))!;
      return {
        loadingPluginId: app.plugins.loadingPluginId,
        styleBeforeTheme: own.nextElementSibling === app.customCss.styleEl,
        styleType: own.getAttribute('type'),
        styleText: own.textContent,
        outline: (() => {
          const el = document.body.createDiv('hakdoc-probe-view');
          const value = getComputedStyle(el).outlineColor;
          el.remove();
          return value;
        })(),
        commandIds: Object.keys(app.commands.commands).filter((command) => command.startsWith(id + ':')),
        editorCommands: Object.keys(app.commands.editorCommands),
        editorCheck: typeof app.commands.commands[id + ':editor'].checkCallback,
        listed: app.commands.listCommands().map((command: any) => command.id),
        ribbon: app.workspace.leftRibbon.items.map((item: any) => item.id),
        ribbonLabel: plugin.ribbonEl.getAttribute('aria-label'),
        statusClass: plugin.statusEl.className,
        statusInBar: plugin.statusEl.parentElement === app.dom.statusBarEl,
        tab: app.setting.pluginTabs.map((tab: any) => [tab.id, tab.name]),
        tabNav: !!app.setting.communityPluginTabContainer.querySelector('[data-setting-id="' + id + '"]'),
        view: 'hakdoc-probe-view' in app.viewRegistry.viewByType,
        cli: app.cli.handlers.get('hakdoc-probe:hello')?.description,
        protocol: app.workspace.protocolHandler.handlers.has('hakdoc-probe'),
        hover: app.workspace.hoverLinkSources['hakdoc-probe'],
        extensions: app.workspace.editorExtensions.length,
      };
    }, PLUGIN_ID);
    expect(state).toMatchObject({
      loadingPluginId: null,
      styleBeforeTheme: true,
      styleType: 'text/css',
      outline: 'rgb(1, 2, 3)',
      commandIds: [`${PLUGIN_ID}:run`, `${PLUGIN_ID}:editor`, `${PLUGIN_ID}:mobile-only`],
      editorCommands: [`${PLUGIN_ID}:editor`],
      editorCheck: 'function',
      ribbon: [`${PLUGIN_ID}:Probe ribbon`],
      ribbonLabel: 'Probe ribbon',
      statusClass: `status-bar-item plugin-${PLUGIN_ID}`,
      statusInBar: true,
      tab: [[PLUGIN_ID, 'HakDoc Probe']],
      tabNav: true,
      view: true,
      cli: '[HakDoc Probe]: says hello',
      protocol: true,
      hover: { display: 'Probe', defaultMod: true },
      extensions: 1,
    });
    expect(state.styleText).toBe(await readFile(path.join(fixtureDir, 'styles.css'), 'utf8'));
    expect(probe.commandReturned).toBe(true);
    expect(probe.commandId).toBe(`${PLUGIN_ID}:run`);
    expect(probe.commandName).toBe('HakDoc Probe: Run the probe');
    // No editor is active, so the editor command is not listed; the others are.
    expect(state.listed).toContain(`${PLUGIN_ID}:run`);
    expect(state.listed).not.toContain(`${PLUGIN_ID}:editor`);
    expect(errors).toEqual([]);
  });

  test('a plugin that throws in onload is rolled back, reported and never stops the boot', async ({ page, request }) => {
    const broken = `const o = require('obsidian');
module.exports = class extends o.Plugin {
  async onload() { this.addCommand({ id: 'x', name: 'X', callback() {} }); throw new Error('boom from onload'); }
};`;
    await putFile(request, '.obsidian/plugins/broken/manifest.json', JSON.stringify({ id: 'broken', name: 'Broken', version: '0.0.1' }));
    await putFile(request, '.obsidian/plugins/broken/main.js', broken);
    try {
      const errors = await openApp(page, request, { enabled: ['broken', PLUGIN_ID] });
      const state = await page.evaluate(() => ({
        ready: app.workspace.layoutReady,
        loaded: Object.keys(app.plugins.plugins),
        enabled: [...app.plugins.enabledPlugins],
        error: app.plugins.loadErrors.broken,
        command: 'broken:x' in app.commands.commands,
        notice: document.querySelector('.notice')?.textContent,
      }));
      expect(state).toEqual({ ready: true, loaded: [PLUGIN_ID], enabled: ['broken', PLUGIN_ID], error: 'boom from onload', command: false, notice: 'Failed to load plugin “broken”' });
      expect(errors.length).toBe(1);
      expect(errors[0]).toContain('Plugin failure: broken');
    } finally {
      await removeFolder(request, '.obsidian/plugins/broken');
    }
  });

  test('restricted mode: nothing is evaluated until the user consents', async ({ page, request }) => {
    const errors = await openApp(page, request, { pluginsAllowed: null });
    expect(await page.evaluate(() => (window as any).__probe)).toBeUndefined();
    await expect(page.locator('.modal.mod-trust-folder')).toBeVisible();
    expect(await page.evaluate((id) => app.plugins.loadPlugin(id), PLUGIN_ID)).toBeUndefined();
    await page.locator('.modal.mod-trust-folder button.mod-cta').click();
    await page.waitForFunction(() => (window as any).__probe?.onload);
    // With the layout long ready, the plugin's callback ran at once.
    expect(await page.evaluate(() => (window as any).__probe.onload.layoutReady)).toBe(true);
    await expect(page.locator('.modal.mod-settings')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('an action in the page URL reaches the protocol handler a plugin registered', async ({ page, request }) => {
    const errors = await openApp(page, request, { query: '?action=hakdoc-probe&file=Some%20Note&flag' });
    expect(await page.evaluate(() => (window as any).__probe.protocol)).toEqual({ action: 'hakdoc-probe', file: 'Some Note', flag: 'true' });
    expect(new URL(page.url()).search).toBe('');
    expect(errors).toEqual([]);
  });
});

test.describe('when start-up fails', () => {
  test('an unreachable server leaves a readable screen with a retry button, not a blank page', async ({ page, request }) => {
    await page.route('**/api/health', (route) => route.abort());
    for (const name of ['manifest.json', 'main.js']) await putFile(request, `${PLUGIN_DIR}/${name}`, await readFile(path.join(fixtureDir, name)));
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));
    await page.route(`**${PAGE_PATH}*`, (route) => route.fulfill({ contentType: 'text/html', body: PAGE }));
    await page.route('**/plugin-host-e2e.js', (route) => route.fulfill({ contentType: 'text/javascript', body: bundle.js }));
    await page.route('**/plugin-host-e2e.css', (route) => route.fulfill({ contentType: 'text/css', body: bundle.css }));
    await page.goto(PAGE_PATH);
    const screen = page.locator('.app-splash.mod-error');
    await expect(screen).toBeVisible();
    await expect(screen.locator('h1')).toHaveText('The HakDoc server cannot be reached');
    await expect(screen.getByRole('button', { name: 'Try again' })).toBeFocused();
    // It covers the viewport and is legible without the app stylesheet.
    const box = await screen.boundingBox();
    const viewport = page.viewportSize()!;
    expect([Math.round(box!.width), Math.round(box!.height)]).toEqual([viewport.width, viewport.height]);
    expect(await page.evaluate(() => [typeof (window as any).__probe, !!document.querySelector('.app-container')])).toEqual(['undefined', false]);
    expect(pageErrors).toEqual([]);

    // Retry reloads; with the server back the app starts.
    await page.unroute('**/api/health');
    await screen.getByRole('button', { name: 'Try again' }).click();
    await page.waitForFunction(() => (window as any).app?.workspace?.layoutReady === true);
    await expect(page.locator('.app-splash')).toHaveCount(0);
  });
});

test.describe('after start-up', () => {
  test('a real key press runs the command bound to it, and only when it is available', async ({ page, request }) => {
    const errors = await openApp(page, request);
    // `Mod` follows the platform the page reports (the device profile's user agent), which need not
    // be the machine the test runs on.
    const mod = await page.evaluate(() => (/Mac|iPhone|iPad/.test(navigator.userAgent) ? 'Meta' : 'Control'));
    await page.keyboard.press(`${mod}+Shift+9`);
    expect(await page.evaluate(() => (window as any).__probe.commandRuns)).toBe(1);
    // The same key without the modifiers is nobody's hotkey.
    await page.keyboard.press('9');
    expect(await page.evaluate(() => (window as any).__probe.commandRuns)).toBe(1);
    // Kanban wraps `executeCommand` in place; a hotkey must go through the wrapper.
    await page.evaluate(() => {
      const ids: string[] = ((window as any).__seenCommands = []);
      const original = app.commands.executeCommand;
      app.commands.executeCommand = function (command: any, evt: any) {
        ids.push(command.id);
        return original.call(this, command, evt);
      };
    });
    await page.keyboard.press(`${mod}+Shift+9`);
    expect(await page.evaluate(() => (window as any).__seenCommands)).toEqual(['hakdoc-probe:run']);
    await page.keyboard.press(`${mod}+,`);
    await expect(page.locator('.modal.mod-settings')).toBeVisible();
    const state = await page.evaluate(() => ({ runs: (window as any).__probe.commandRuns, last: app.lastEvent?.type, open: app.setting.isOpen }));
    expect(state).toEqual({ runs: 2, last: 'keydown', open: true });
    await page.keyboard.press('Escape');
    await expect(page.locator('.modal.mod-settings')).toHaveCount(0);
    expect(await page.evaluate(() => app.setting.isOpen)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('settings modal: the plugin tab renders, built-in controls write the vault config', async ({ page, request }) => {
    const errors = await openApp(page, request);
    await page.evaluate(() => {
      app.setting.open();
      app.setting.openTabById('hakdoc-probe');
    });
    await expect(page.locator('.modal.mod-settings.mod-sidebar-layout .vertical-tab-content h2')).toHaveText('Probe settings');
    await expect(page.locator('.vertical-tab-nav-item.is-active')).toHaveAttribute('data-setting-id', PLUGIN_ID);
    expect(await page.evaluate(() => (window as any).__probe.settingTabDisplays)).toBe(1);

    // Appearance: the colour scheme drop-down flips the body class and lands in appearance.json.
    await page.evaluate(() => app.setting.openTabById('appearance'));
    await page.locator('.vertical-tab-content select.dropdown').first().selectOption('moonstone');
    await expect(page.locator('body')).toHaveClass(/theme-light/);
    await page.locator('.vertical-tab-content select.dropdown').first().selectOption('obsidian');
    await expect(page.locator('body')).toHaveClass(/theme-dark/);
    expect(await page.evaluate(() => [app.vault.config.theme, app.isDarkMode(), app.getTheme()])).toEqual(['obsidian', true, 'obsidian']);

    // Editor: a declared toggle is bound to its config key.
    await page.evaluate(() => app.setting.openTabById('editor'));
    const lineNumbers = page.locator('.setting-item', { hasText: 'Show line numbers' }).locator('.checkbox-container');
    await expect(lineNumbers).not.toHaveClass(/is-enabled/);
    await lineNumbers.click();
    expect(await page.evaluate(() => app.vault.config.showLineNumber)).toBe(true);

    // The sidebar is keyboard-reachable: exactly one entry is in the tab order.
    expect(await page.locator('.vertical-tab-header-group-container .vertical-tab-nav-item[tabindex="0"]').count()).toBe(1);
    await page.evaluate(() => app.setting.close());
    expect(await page.evaluate(() => [app.setting.activeTab, app.setting.lastTabId])).toEqual([null, 'editor']);
    expect(errors).toEqual([]);
  });

  test('plugin data: own saves stay silent, a change made elsewhere is reported once', async ({ page, request }) => {
    const errors = await openApp(page, request);
    await page.evaluate(async (id) => {
      const plugin = app.plugins.plugins[id];
      plugin.settings.count = 2;
      await plugin.saveSettings();
      plugin.settings.count = 3;
      await plugin.saveSettings();
    }, PLUGIN_ID);
    expect(await readVaultFile(request, `${PLUGIN_DIR}/data.json`)).toBe('{\n  "greeting": "from data.json",\n  "count": 3\n}');
    // The change events of both saves have arrived and the 50 ms debounce has run by now.
    await page.waitForTimeout(600);
    expect(await page.evaluate(() => (window as any).__probe.external)).toEqual([]);

    // Another client (this test) writes the file.
    await putFile(request, `${PLUGIN_DIR}/data.json`, JSON.stringify({ greeting: 'changed elsewhere' }), Date.now() + 2000);
    await expect.poll(() => page.evaluate(() => (window as any).__probe.external)).toEqual(['changed elsewhere']);
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => (window as any).__probe.external)).toEqual(['changed elsewhere']);
    expect(errors).toEqual([]);
  });

  test('disable and enable: unload order, stylesheet, user-initiated hooks, the saved list', async ({ page, request }) => {
    const errors = await openApp(page, request);
    const afterDisable = await page.evaluate(async (id) => {
      const probe = (window as any).__probe;
      await app.plugins.disablePluginAndSave(id);
      return {
        unloads: probe.unloads,
        styled: Array.from(document.head.querySelectorAll('style')).some((el) => el.textContent!.includes('hakdoc-probe-view')),
        loaded: id in app.plugins.plugins,
        commands: Object.keys(app.commands.commands).filter((command) => command.startsWith(id)),
        cli: app.cli.handlers.size,
        tabs: app.setting.pluginTabs.length,
        view: 'hakdoc-probe-view' in app.viewRegistry.viewByType,
        detached: app.workspace.detachedTypes,
        ribbonButton: !!app.workspace.leftRibbon.items[0].buttonEl,
        // The plugin's own items: the shell and the core plugins keep theirs in the bar.
        status: app.dom.statusBarEl.querySelectorAll(`.plugin-${id}`).length,
        protocol: app.workspace.protocolHandler.handlers.has('hakdoc-probe'),
      };
    }, PLUGIN_ID);
    expect(afterDisable).toEqual({
      // The child first; then cleanups in reverse: the one registered after load still sees the
      // stylesheet, the one registered in onload does not; onunload last.
      unloads: ['child', 'late cleanup, styled: true', 'cleanup registered in onload, styled: false', 'onunload'],
      styled: false,
      loaded: false,
      commands: [],
      cli: 0,
      tabs: 0,
      view: false,
      detached: ['hakdoc-probe-view'],
      ribbonButton: false,
      status: 0,
      protocol: false,
    });
    await expect.poll(() => readVaultFile(request, '.obsidian/community-plugins.json'), { timeout: 5000 }).toBe('[]');

    const afterEnable = await page.evaluate(async (id) => {
      const ok = await app.plugins.enablePluginAndSave(id);
      const probe = (window as any).__probe;
      return { ok, userEnables: probe.userEnables, styledAtUserEnable: probe.userEnableStyled, fresh: probe.unloads.length === 0, ready: probe.onload.layoutReady };
    }, PLUGIN_ID);
    expect(afterEnable).toEqual({ ok: true, userEnables: 1, styledAtUserEnable: true, fresh: true, ready: true });
    await expect.poll(() => readVaultFile(request, '.obsidian/community-plugins.json'), { timeout: 5000 }).toBe(`[\n  "${PLUGIN_ID}"\n]`);
    expect(errors).toEqual([]);
  });

  test('custom CSS: theme and snippets are real stylesheets in order and reload when a file changes', async ({ page, request }) => {
    await putFile(request, '.obsidian/themes/E2E Theme/manifest.json', JSON.stringify({ name: 'E2E Theme', version: '1.0.0' }));
    await putFile(request, '.obsidian/themes/E2E Theme/theme.css', '/* e2e theme */ body { --e2e-theme: 1; }');
    await putFile(request, '.obsidian/snippets/b-second.css', 'body { --e2e-snippet: second; }');
    await putFile(request, '.obsidian/snippets/a-first.css', 'body { --e2e-snippet: first; --e2e-first: 1; }');
    try {
      const errors = await openApp(page, request);
      const initial = await page.evaluate(async () => {
        const events: unknown[][] = [];
        (window as any).__cssEvents = events;
        app.workspace.on('css-change', (...args: unknown[]) => events.push(args));
        await app.customCss.readThemes();
        await app.customCss.readSnippets();
        app.customCss.setTheme('E2E Theme');
        app.customCss.setCssEnabledStatus('b-second', true);
        app.customCss.setCssEnabledStatus('a-first', true);
        await new Promise((resolve) => setTimeout(resolve, 500));
        const styles = Array.from(document.head.querySelectorAll('style'));
        const themeIndex = styles.indexOf(app.customCss.styleEl);
        return {
          themes: Object.keys(app.customCss.themes),
          snippets: app.customCss.snippets,
          themeText: app.customCss.styleEl.textContent,
          pluginBefore: styles[themeIndex - 1]?.textContent?.includes('hakdoc-probe-view'),
          after: styles.slice(themeIndex + 1).map((el) => el.textContent),
          extra: app.customCss.extraStyleEls.length,
          computed: ['--e2e-theme', '--e2e-snippet', '--e2e-first'].map((name) => getComputedStyle(document.body).getPropertyValue(name).trim()),
          config: [app.vault.config.cssTheme, app.vault.config.enabledCssSnippets],
          events: events.length,
          bare: events.every((args) => args.length === 0),
        };
      });
      expect(initial).toMatchObject({
        themes: ['E2E Theme'],
        snippets: ['a-first', 'b-second'],
        themeText: '/* e2e theme */ body { --e2e-theme: 1; }',
        pluginBefore: true,
        // Alphabetical, so the later snippet wins the cascade.
        after: ['body { --e2e-snippet: first; --e2e-first: 1; }', 'body { --e2e-snippet: second; }'],
        extra: 2,
        computed: ['1', 'second', '1'],
        config: ['E2E Theme', ['a-first', 'b-second']],
        bare: true,
      });
      expect(initial.events).toBeGreaterThanOrEqual(1);

      // Another client edits the theme and a snippet: both style elements follow without a reload.
      await putFile(request, '.obsidian/themes/E2E Theme/theme.css', 'body { --e2e-theme: 2; }');
      await putFile(request, '.obsidian/snippets/b-second.css', 'body { --e2e-snippet: third; }');
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--e2e-theme').trim())).toBe('2');
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--e2e-snippet').trim())).toBe('third');
      expect(await page.evaluate(() => (window as any).__cssEvents.length)).toBeGreaterThan(initial.events);
      expect(errors).toEqual([]);
    } finally {
      await removeFolder(request, '.obsidian/themes');
      await removeFolder(request, '.obsidian/snippets');
      await putFile(request, '.obsidian/appearance.json', '{}');
    }
  });

  test('community plugins: browse the registry, install on request, enable, uninstall', async ({ page, request }) => {
    const errors = await openApp(page, request);
    registryRequests.length = 0;
    await page.evaluate(() => {
      app.setting.open();
      app.setting.openTabById('community-plugins');
    });
    await page.locator('.vertical-tab-content button', { hasText: 'Browse' }).click();
    const browser = page.locator('.modal.mod-community-modal');
    await expect(browser.locator('.community-item')).toHaveCount(2);
    // Opening the browser fetched the lists and nothing of any plugin.
    expect(registryRequests.filter((entry) => entry.includes('/stub/'))).toEqual([]);

    await browser.locator('input[type="search"]').fill('hello');
    await expect(browser.locator('.community-item')).toHaveCount(1);
    await browser.locator('.community-item').click();
    await expect(browser.locator('.community-modal-info-name')).toHaveText('Stub Hello');
    await expect(browser.locator('.community-modal-readme')).toContainText('The description from the stub README.');
    const install = browser.locator('.community-modal-button-container button', { hasText: 'Install' });
    await expect(install).toBeEnabled();
    // Looking at a plugin downloads its manifest and README, never its code.
    expect(registryRequests.some((entry) => entry.includes('/releases/download/'))).toBe(false);
    expect(await readVaultFile(request, '.obsidian/plugins/stub-hello/main.js')).toBeNull();

    await install.click();
    const enable = browser.locator('.community-modal-button-container button', { hasText: 'Enable' });
    await expect(enable).toBeVisible();
    const mainJs = await readVaultFile(request, '.obsidian/plugins/stub-hello/main.js');
    expect(mainJs).toContain('class StubHello');
    expect(mainJs).not.toContain('sourceMappingURL');
    expect(mainJs!.trimEnd().endsWith('/* nosourcemap */')).toBe(true);
    expect(await readVaultFile(request, '.obsidian/plugins/stub-hello/styles.css')).toBe('.stub-hello { color: rgb(4, 5, 6); }');
    expect(JSON.parse((await readVaultFile(request, '.obsidian/plugins/stub-hello/manifest.json'))!).version).toBe('2.0.0');
    // Installed is not enabled: nothing ran yet.
    expect(await page.evaluate(() => [(window as any).__stubHello ?? null, 'stub-hello' in app.plugins.manifests, app.plugins.enabledPlugins.has('stub-hello')])).toEqual([null, true, false]);

    await enable.click();
    await expect(browser.locator('.community-modal-button-container button', { hasText: 'Disable' })).toBeVisible();
    expect(await page.evaluate(() => (window as any).__stubHello)).toEqual({ loaded: true, id: 'stub-hello', version: '2.0.0', userEnabled: true });

    // A desktop-only plugin is listed, with the reason, and cannot be installed.
    await browser.locator('input[type="search"]').fill('desktop');
    await browser.locator('.community-item').click();
    await expect(browser.locator('.community-modal-info-notes')).toContainText('needs the desktop app');
    await expect(browser.locator('.community-modal-button-container button', { hasText: 'Install' })).toBeDisabled();

    // Uninstall through the installed list of the settings tab.
    await page.keyboard.press('Escape');
    await expect(browser).toHaveCount(0);
    const row = page.locator('.installed-plugins-container .setting-item', { hasText: 'Stub Hello' });
    await expect(row).toBeVisible();
    await row.locator('.extra-setting-button[aria-label="Uninstall"]').click();
    await page.locator('.modal-container.mod-confirmation button.mod-warning').click();
    await expect(row).toHaveCount(0);
    expect(await page.evaluate(() => [(window as any).__stubHello.loaded, 'stub-hello' in app.plugins.manifests])).toEqual([false, false]);
    await expect.poll(() => readVaultFile(request, '.obsidian/plugins/stub-hello/manifest.json')).toBeNull();
    expect(errors).toEqual([]);
  });
});

// Opt-in: point HAKDOC_PLUGIN_BUNDLES at a folder of `<id>/main.js` + `manifest.json` (public release
// bundles of real community plugins). Each bundle is evaluated with the real wrapper and `require`,
// its class constructed, and `onload` attempted on the fakes. Evaluation and construction must
// succeed; how far `onload` gets on fakes is printed, not asserted (the conformance suite owns that).
const bundlesDir = process.env.HAKDOC_PLUGIN_BUNDLES;
test.describe('real plugin bundles', () => {
  test.skip(!bundlesDir, 'set HAKDOC_PLUGIN_BUNDLES to run');

  test('every bundle evaluates and constructs through the loader', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { readdir } = await import('node:fs/promises');
    const ids: string[] = [];
    for (const entry of await readdir(bundlesDir!, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('_')) continue;
      let manifest: { id: string };
      try {
        manifest = JSON.parse(await readFile(path.join(bundlesDir!, entry.name, 'manifest.json'), 'utf8'));
      } catch {
        continue;
      }
      await putFile(request, `.obsidian/plugins/${manifest.id}/manifest.json`, JSON.stringify(manifest));
      await putFile(request, `.obsidian/plugins/${manifest.id}/main.js`, await readFile(path.join(bundlesDir!, entry.name, 'main.js')));
      ids.push(manifest.id);
    }
    try {
      await openApp(page, request, { enabled: [] });
      const results = await page.evaluate(async (pluginIds) => {
        await app.plugins.loadManifests();
        const out: Record<string, { evaluated: boolean; constructed: boolean; onload: string }> = {};
        for (const id of pluginIds) {
          const result = (out[id] = { evaluated: false, constructed: false, onload: 'not run' });
          try {
            const manifest = app.plugins.manifests[id];
            const source = await app.vault.adapter.read(manifest.dir + '/main.js');
            const pluginClass = HakDocHost.evaluatePlugin(id, source, HakDocHost.createPluginRequire(id));
            result.evaluated = true;
            const instance = new pluginClass(app, manifest);
            result.constructed = instance instanceof HakDocHost.Plugin;
            app.plugins.plugins[id] = instance;
            app.plugins.loadingPluginId = id;
            try {
              await Promise.race([instance.load(), new Promise((_, reject) => setTimeout(() => reject(new Error('onload timed out')), 15000))]);
              result.onload = 'ok';
            } catch (error: any) {
              result.onload = String(error?.stack ?? error).split('\n').slice(0, 3).join(' | ');
            }
          } catch (error: any) {
            result.onload = 'before onload: ' + String(error?.stack ?? error).split('\n').slice(0, 3).join(' | ');
          } finally {
            app.plugins.loadingPluginId = null;
          }
        }
        return out;
      }, ids);
      console.log(JSON.stringify(results, null, 2));
      for (const id of ids) expect(results[id], id).toMatchObject({ evaluated: true, constructed: true });
    } finally {
      for (const id of ids) await removeFolder(request, `.obsidian/plugins/${id}`);
    }
  });
});
