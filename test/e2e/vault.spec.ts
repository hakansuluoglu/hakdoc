// Real-browser run of the vault layer against the real server: the parts the unit tests only see
// through stand-ins — the browser's own WebSocket, fetch failures, and IndexedDB surviving a reload.
//
// The app is not composed yet, so this spec bundles the vault modules itself and injects them into
// a document the server really served (same origin: the API and the event socket work as in the app).
// The document must come from the server and not from a Playwright route: Chrome treats a fulfilled
// route as a public address and then blocks the WebSocket to the loopback server.
import { expect, test, type Page } from '@playwright/test';
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/** Any inert document of the server's origin will do; this one runs no application code. */
const PAGE_PATH = '/api/health';

/* eslint-disable @typescript-eslint/no-explicit-any */
// Only exists inside the page once the bundle ran.
declare const HakDocVault: any;

let bundle = '';

test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `
        import { ServerApi } from './web/src/server/api';
        import { ServerEvents } from './web/src/server/events';
        import { HttpAdapter } from './web/src/obsidian/vault/http-adapter';
        import { Vault } from './web/src/obsidian/vault/vault';

        /** Boots the vault the way the app's boot sequence does (design/seams.md §2.1). */
        export async function boot() {
          const api = new ServerApi('');
          const events = new ServerEvents(api.eventsUrl());
          await new Promise((resolve) => { events.on('open', resolve); events.start(); });
          const health = await api.health();
          const tree = api.tree();
          const configFiles = api.readMany(['.obsidian/app.json', '.obsidian/appearance.json']);
          const adapter = new HttpAdapter(api);
          const app = { api, events, appId: health.appId };
          const vault = new Vault(app, adapter, health.vaultName);
          app.vault = vault;
          adapter.prime(await configFiles);
          await vault.loadConfig();
          vault.populate(await tree);
          const log = [];
          for (const name of ['create', 'modify', 'delete', 'rename']) vault.on(name, (file) => log.push(name + ' ' + file.path));
          const sync = [];
          vault.on('hakdoc:sync', (state) => sync.push(state));
          Object.assign(window, { vault, adapter, vaultLog: log, syncLog: sync, appId: health.appId });
          return health.appId;
        }

        /** Only the adapter and its persisted queue, as a page has them before the tree is loaded. */
        export async function openAdapter(appId) {
          const adapter = new HttpAdapter(new ServerApi(''));
          await adapter.openQueue(appId + '-hakdoc-writes');
          Object.assign(window, { adapter });
          return adapter.pendingWrites;
        }
      `,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'HakDocVault',
    target: 'es2022',
    logLevel: 'silent',
  });
  bundle = result.outputFiles[0]!.text;
});

/** Opens an inert page on the server's origin and loads the vault bundle into it. */
async function open(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(PAGE_PATH);
  await page.addScriptTag({ content: bundle });
  return errors;
}

/** Reloads the page; the bundle has to be injected again, IndexedDB is what remains. */
async function reload(page: Page): Promise<void> {
  await page.reload();
  await page.addScriptTag({ content: bundle });
}

/** Makes every file request of this page fail the way a dead connection does. */
async function cutConnection(page: Page): Promise<void> {
  await page.route('**/api/fs/**', (route) => route.abort('internetdisconnected'));
}

async function restoreConnection(page: Page): Promise<void> {
  await page.unroute('**/api/fs/**');
}

async function serverText(page: Page, filePath: string): Promise<string> {
  const response = await page.request.get(`/api/fs/file?path=${encodeURIComponent(filePath)}`);
  expect(response.ok(), `GET ${filePath}`).toBe(true);
  return response.text();
}

test.describe('vault in a real browser', () => {
  test('loads the fixture vault and round-trips a note', async ({ page }, testInfo) => {
    const errors = await open(page);
    await page.evaluate(() => HakDocVault.boot());
    const notePath = `e2e-${testInfo.project.name}-roundtrip.md`;
    const result = await page.evaluate(async (notePath) => {
      const vault = (window as any).vault;
      const welcome = vault.getFileByPath('Welcome.md');
      const created = await vault.create(notePath, 'çay ☕ first');
      await vault.modify(created, 'çay ☕ second');
      return {
        files: vault.getMarkdownFiles().length,
        welcome: welcome ? (await vault.cachedRead(welcome)).length : -1,
        hasConfigDir: vault.getAbstractFileByPath('.obsidian') !== null,
        text: await vault.read(created),
        resource: vault.getResourcePath(created),
        online: vault.isOnline,
      };
    }, notePath);
    expect(result.files).toBeGreaterThan(3);
    expect(result.welcome).toBeGreaterThan(0);
    expect(result.hasConfigDir).toBe(false);
    expect(result.text).toBe('çay ☕ second');
    expect(result.resource).toContain('/api/fs/file?path=');
    expect(result.online).toBe(true);
    expect(await serverText(page, notePath)).toBe('çay ☕ second');
    expect(errors).toEqual([]);
  });

  test('a note edited in one tab shows up in a second tab', async ({ context }, testInfo) => {
    const first = await context.newPage();
    const second = await context.newPage();
    const errors = [...(await open(first)), ...(await open(second))];
    await first.evaluate(() => HakDocVault.boot());
    await second.evaluate(() => HakDocVault.boot());
    const notePath = `e2e-${testInfo.project.name}-two-tabs.md`;

    await first.evaluate(async (notePath) => {
      const vault = (window as any).vault;
      await vault.create(notePath, 'written in tab one');
    }, notePath);
    await expect.poll(() => second.evaluate((notePath) => (window as any).vault.getFileByPath(notePath) !== null, notePath)).toBe(true);
    expect(await second.evaluate(async (notePath) => (window as any).vault.read((window as any).vault.getFileByPath(notePath)), notePath)).toBe('written in tab one');

    await first.evaluate(async (notePath) => {
      const vault = (window as any).vault;
      await vault.modify(vault.getFileByPath(notePath), 'edited in tab one');
    }, notePath);
    await expect.poll(() => second.evaluate((notePath) => (window as any).vaultLog.includes(`modify ${notePath}`), notePath)).toBe(true);
    expect(await second.evaluate(async (notePath) => (window as any).vault.cachedRead((window as any).vault.getFileByPath(notePath)), notePath)).toBe('edited in tab one');

    // The writing tab heard about each of its own changes exactly once.
    await first.waitForTimeout(800);
    expect(await first.evaluate(() => (window as any).vaultLog)).toEqual([`create ${notePath}`, `modify ${notePath}`]);
    expect(errors).toEqual([]);
  });

  test('an edit made without a connection survives a reload and is delivered afterwards', async ({ page }, testInfo) => {
    const errors = await open(page);
    const appId: string = await page.evaluate(() => HakDocVault.boot());
    const notePath = `e2e-${testInfo.project.name}-offline.md`;
    await page.evaluate(async (notePath) => {
      await (window as any).vault.create(notePath, 'before the tunnel');
    }, notePath);

    await cutConnection(page);
    const offline = await page.evaluate(async (notePath) => {
      const vault = (window as any).vault;
      const file = vault.getFileByPath(notePath);
      await vault.modify(file, 'typed in the tunnel');
      await vault.createBinary(`${notePath}.bin`, new Uint8Array([0, 255, 7, 42]).buffer);
      return { online: vault.isOnline, pending: vault.pendingWrites, text: await vault.read(file), sync: (window as any).syncLog.at(-1) };
    }, notePath);
    expect(offline).toMatchObject({ online: false, pending: 2, text: 'typed in the tunnel' });
    expect(offline.sync).toMatchObject({ online: false, pending: 2 });
    expect(await serverText(page, notePath)).toBe('before the tunnel');

    // The tab is reloaded while the connection is still down: the queue comes back from IndexedDB.
    await reload(page);
    const restored = await page.evaluate(async ([appId, notePath]) => {
      const pending = await HakDocVault.openAdapter(appId);
      const adapter = (window as any).adapter;
      return {
        pending,
        text: await adapter.read(notePath),
        binary: [...new Uint8Array(await adapter.readBinary(`${notePath}.bin`))],
      };
    }, [appId, notePath] as const);
    expect(restored).toEqual({ pending: 2, text: 'typed in the tunnel', binary: [0, 255, 7, 42] });
    expect(await serverText(page, notePath)).toBe('before the tunnel');

    await restoreConnection(page);
    await page.evaluate(() => (window as any).adapter.flush());
    await expect.poll(() => page.evaluate(() => (window as any).adapter.pendingWrites)).toBe(0);
    expect(await serverText(page, notePath)).toBe('typed in the tunnel');
    const binary = await page.request.get(`/api/fs/file?path=${encodeURIComponent(`${notePath}.bin`)}`);
    expect([...(await binary.body())]).toEqual([0, 255, 7, 42]);

    // Nothing is left behind for the next page load.
    await reload(page);
    expect(await page.evaluate((appId) => HakDocVault.openAdapter(appId), appId)).toBe(0);
    expect(errors).toEqual([]);
  });
});
