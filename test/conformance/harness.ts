// The conformance harness: one fresh vault and one server per scenario, the acceptance plugins
// copied in from outside the repository, the built app opened in real Chrome, and everything that
// goes wrong on the way collected for the report.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect, type Page, type TestInfo } from '@playwright/test';

export { expect };

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RESULTS_DIR = path.join(ROOT, 'test-results/conformance');

/** The acceptance set: short key used by the suite, folder name of the public release files. */
export const PLUGIN_FOLDERS = {
  dataview: 'dataview',
  templater: 'templater-obsidian',
  calendar: 'calendar',
  tasks: 'obsidian-tasks-plugin',
  kanban: 'obsidian-kanban',
  'style-settings': 'obsidian-style-settings',
  copilot: 'copilot',
  voice: 'voice',
} as const;
export type PluginKey = keyof typeof PLUGIN_FOLDERS;
export const ALL_PLUGINS = Object.keys(PLUGIN_FOLDERS) as PluginKey[];

/**
 * Where the third-party files are. They are never committed: an environment variable names the
 * folder, the default is the git-ignored `.research/<kind>` of this checkout or, in a worktree, of
 * the main checkout.
 */
function bundleDir(kind: 'plugins' | 'themes'): string {
  const fromEnv = process.env[kind === 'plugins' ? 'HAKDOC_PLUGIN_BUNDLES' : 'HAKDOC_THEME_BUNDLES'];
  if (fromEnv) return path.resolve(fromEnv);
  const local = path.join(ROOT, '.research', kind);
  if (existsSync(local)) return local;
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8' }).trim();
    return path.join(path.dirname(common), '.research', kind);
  } catch {
    return local;
  }
}

export const PLUGIN_BUNDLES = bundleDir('plugins');
export const THEME_BUNDLES = bundleDir('themes');

/** The reason to skip a scenario, or `null` when every file it needs is there. */
export function missingBundles(plugins: readonly PluginKey[], theme?: string): string | null {
  for (const key of plugins) {
    const dir = path.join(PLUGIN_BUNDLES, PLUGIN_FOLDERS[key]);
    if (!existsSync(path.join(dir, 'main.js')) || !existsSync(path.join(dir, 'manifest.json'))) {
      return `the release files of "${key}" are not at ${dir} (set HAKDOC_PLUGIN_BUNDLES to the folder that holds them)`;
    }
  }
  if (theme && !existsSync(path.join(THEME_BUNDLES, theme, 'theme.css'))) {
    return `the theme "${theme}" is not at ${path.join(THEME_BUNDLES, theme)} (set HAKDOC_THEME_BUNDLES to the folder that holds it)`;
  }
  return null;
}

export interface ScenarioOptions {
  /** Name of the scenario in the report and in the screenshot folder. */
  name: string;
  plugins: readonly PluginKey[];
  theme?: string;
  /** Notes written into the vault on top of the fixture vault: vault path to text. */
  notes?: Record<string, string>;
  /** Values merged into `.obsidian/app.json`. */
  appConfig?: Record<string, unknown>;
  /** Values merged into `.obsidian/appearance.json`. */
  appearance?: Record<string, unknown>;
  /** `data.json` per plugin id, written before the app starts. */
  pluginData?: Record<string, unknown>;
  /** CSS snippets: name (without `.css`) to text. All of them are enabled. */
  snippets?: Record<string, string>;
  /** Console errors that are expected in this scenario; each one is explained in the report. */
  allowConsole?: RegExp[];
  /** Uncaught page errors that are expected in this scenario; each one is explained in the report. */
  allowPageErrors?: RegExp[];
}

/**
 * `known`: the check ran and failed in a way the report already explains (a defect that is not
 * fixed here). It is shown as a failure, with the first error, and does not fail the run; when it
 * starts passing it is recorded as a pass.
 */
export type CheckStatus = 'pass' | 'fail' | 'blocked' | 'known';

export interface CheckResult {
  name: string;
  status: CheckStatus;
  /** First line of the error for `fail`, the missing dependency for `blocked`. */
  detail?: string;
}

export interface OutsideRequest {
  host: string;
  /** `browser`: a request the page made itself; `proxy`: one it asked the server to make (`requestUrl`). */
  via: 'browser' | 'proxy' | 'websocket';
  method: string;
  path: string;
}

export interface ScenarioResult {
  /** Identifies the run that wrote this file (set by tools/conformance/run.mjs), so the report can tell a fresh result from an old one. */
  run: string | null;
  scenario: string;
  project: string;
  plugins: Array<{ id: string; version: string }>;
  theme: string | null;
  checks: CheckResult[];
  loaded: string[];
  loadErrors: Record<string, string>;
  pageErrors: string[];
  consoleErrors: string[];
  allowedConsoleErrors: string[];
  failedRequests: string[];
  httpErrors: string[];
  outside: OutsideRequest[];
  notices: string[];
}

interface Server {
  process: ChildProcess;
  vaultDir: string;
  dataDir: string;
  log: string[];
}

async function copyDir(from: string, to: string): Promise<void> {
  await fs.cp(from, to, { recursive: true });
}

async function mergeJson(file: string, values: Record<string, unknown> | undefined): Promise<void> {
  if (!values) return;
  let current: Record<string, unknown> = {};
  try {
    current = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>;
  } catch {
    // A missing or empty file starts from nothing.
  }
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ ...current, ...values }, null, 2));
}

async function prepareVault(options: ScenarioOptions): Promise<{ vaultDir: string; installed: Array<{ id: string; version: string }> }> {
  const vaultDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-conformance-vault-')));
  await copyDir(path.join(ROOT, 'test/fixtures/vault'), vaultDir);
  const configDir = path.join(vaultDir, '.obsidian');
  const installed: Array<{ id: string; version: string }> = [];
  for (const key of options.plugins) {
    const from = path.join(PLUGIN_BUNDLES, PLUGIN_FOLDERS[key]);
    const manifest = JSON.parse(await fs.readFile(path.join(from, 'manifest.json'), 'utf8')) as { id: string; version: string };
    const to = path.join(configDir, 'plugins', manifest.id);
    await fs.mkdir(to, { recursive: true });
    // Exactly what the installer writes: the three release files, nothing else from the folder.
    for (const file of ['manifest.json', 'main.js', 'styles.css']) {
      if (existsSync(path.join(from, file))) await fs.copyFile(path.join(from, file), path.join(to, file));
    }
    installed.push({ id: manifest.id, version: manifest.version });
  }
  await fs.writeFile(path.join(configDir, 'community-plugins.json'), JSON.stringify(installed.map((plugin) => plugin.id), null, 2));
  for (const [id, data] of Object.entries(options.pluginData ?? {})) {
    await fs.mkdir(path.join(configDir, 'plugins', id), { recursive: true });
    await fs.writeFile(path.join(configDir, 'plugins', id, 'data.json'), JSON.stringify(data, null, 2));
  }
  const appearance: Record<string, unknown> = { ...options.appearance };
  if (options.theme) {
    const to = path.join(configDir, 'themes', options.theme);
    await fs.mkdir(to, { recursive: true });
    for (const file of ['manifest.json', 'theme.css']) await fs.copyFile(path.join(THEME_BUNDLES, options.theme, file), path.join(to, file));
    appearance.cssTheme = options.theme;
  }
  if (options.snippets) {
    await fs.mkdir(path.join(configDir, 'snippets'), { recursive: true });
    for (const [name, text] of Object.entries(options.snippets)) await fs.writeFile(path.join(configDir, 'snippets', `${name}.css`), text);
    appearance.enabledCssSnippets = Object.keys(options.snippets);
  }
  await mergeJson(path.join(configDir, 'appearance.json'), Object.keys(appearance).length ? appearance : undefined);
  await mergeJson(path.join(configDir, 'app.json'), options.appConfig);
  for (const [notePath, text] of Object.entries(options.notes ?? {})) {
    const file = path.join(vaultDir, notePath);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
  }
  return { vaultDir, installed };
}

async function startServer(port: number, vaultDir: string): Promise<Server> {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-conformance-data-')));
  const log: string[] = [];
  const child = spawn(process.execPath, [path.join(ROOT, 'tools/conformance/start-server.mjs'), String(port), vaultDir, dataDir], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk: Buffer) => log.push(chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => log.push(chunk.toString()));
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`the server exited with code ${child.exitCode} (is port ${port} in use?)\n${log.join('')}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.ok) {
        const health = (await response.json()) as { vault?: string };
        // Another server on the port would make every assertion about the vault meaningless.
        if (health.vault && path.basename(health.vault) !== path.basename(vaultDir)) throw new Error(`port ${port} is served by another process (vault ${health.vault})`);
        break;
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('served by another process')) {
        child.kill('SIGKILL');
        throw error;
      }
    }
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`the server did not answer on port ${port} within 30 s\n${log.join('')}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { process: child, vaultDir, dataDir, log };
}

async function stopServer(server: Server): Promise<void> {
  if (server.process.exitCode === null) {
    const exited = new Promise<void>((resolve) => server.process.once('exit', () => resolve()));
    server.process.kill('SIGTERM');
    const timer = setTimeout(() => server.process.kill('SIGKILL'), 3000);
    await exited;
    clearTimeout(timer);
  }
  await fs.rm(server.vaultDir, { recursive: true, force: true });
  await fs.rm(server.dataDir, { recursive: true, force: true });
}

function firstLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  // Playwright colours its messages; the report is plain text.
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*m/g, '').split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 3).join(' / ').slice(0, 400);
}

/** One running scenario: the page, the vault on disk, and the record of what was checked. */
export class Scenario {
  readonly page: Page;
  readonly options: ScenarioOptions;
  readonly vaultDir: string;
  readonly result: ScenarioResult;
  private readonly testInfo: TestInfo;
  private readonly local: string;
  private shots = 0;

  constructor(page: Page, options: ScenarioOptions, vaultDir: string, installed: Array<{ id: string; version: string }>, testInfo: TestInfo, origin: string) {
    this.page = page;
    this.options = options;
    this.vaultDir = vaultDir;
    this.testInfo = testInfo;
    this.local = new URL(origin).host;
    this.result = {
      run: process.env.HAKDOC_CONFORMANCE_RUN ?? null,
      scenario: options.name,
      project: testInfo.project.name,
      plugins: installed,
      theme: options.theme ?? null,
      checks: [],
      loaded: [],
      loadErrors: {},
      pageErrors: [],
      consoleErrors: [],
      allowedConsoleErrors: [],
      failedRequests: [],
      httpErrors: [],
      outside: [],
      notices: [],
    };
  }

  get isPhone(): boolean {
    return this.testInfo.project.name === 'phone';
  }

  /** Listeners and routes; called before the first navigation. */
  async attach(): Promise<void> {
    const { page, result } = this;
    const isOutside = (url: URL): boolean => (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'ws:' || url.protocol === 'wss:') && url.host !== this.local;
    const noteOutside = (entry: OutsideRequest): void => {
      if (!result.outside.some((known) => known.host === entry.host && known.via === entry.via && known.path === entry.path && known.method === entry.method)) result.outside.push(entry);
    };

    page.on('pageerror', (error) => {
      const text = (error.stack ?? error.message).split('\n').slice(0, 10).join(' | ').slice(0, 1500);
      if (this.options.allowPageErrors?.some((pattern) => pattern.test(text))) {
        if (!result.allowedConsoleErrors.includes(text)) result.allowedConsoleErrors.push(text);
        return;
      }
      result.pageErrors.push(text);
    });
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text().slice(0, 600);
      let from: URL | null = null;
      try {
        from = new URL(message.location().url);
      } catch {
        from = null;
      }
      // The browser's own line for a request this harness refused; the request is in `outside`.
      if (from && isOutside(from) && /Failed to load resource/.test(text)) return;
      if (this.options.allowConsole?.some((pattern) => pattern.test(text))) {
        if (!result.allowedConsoleErrors.includes(text)) result.allowedConsoleErrors.push(text);
        return;
      }
      result.consoleErrors.push(text);
    });
    page.on('requestfailed', (request) => {
      const url = new URL(request.url());
      if (isOutside(url)) return;
      const reason = request.failure()?.errorText ?? 'failed';
      // Navigations and reloads cancel what was in flight; that is not a defect.
      if (reason === 'net::ERR_ABORTED') return;
      result.failedRequests.push(`${request.method()} ${url.pathname}${url.search}: ${reason}`);
    });
    page.on('response', (response) => {
      if (response.status() < 400) return;
      const url = new URL(response.url());
      if (isOutside(url)) return;
      result.httpErrors.push(`${response.status()} ${response.request().method()} ${url.pathname}${url.search}`.slice(0, 300));
    });

    // Nothing leaves the machine. A request the page makes itself is refused; one it asks the
    // server to make (`requestUrl`) is answered here, as "not found", before it reaches the server.
    await page.route(
      (url) => isOutside(url),
      async (route) => {
        const url = new URL(route.request().url());
        noteOutside({ host: url.host, via: 'browser', method: route.request().method(), path: url.pathname });
        await route.abort('internetdisconnected');
      },
    );
    await page.route('**/api/request', async (route) => {
      let target: URL | null = null;
      let method = 'GET';
      try {
        const body = route.request().postDataJSON() as { url?: string; method?: string };
        target = new URL(String(body.url));
        method = body.method ?? 'GET';
      } catch {
        target = null;
      }
      noteOutside({ host: target?.host ?? '(unparseable)', via: 'proxy', method, path: target?.pathname ?? '' });
      await route.fulfill({
        status: 200,
        contentType: 'application/vnd.hakdoc.proxied',
        body: `${JSON.stringify({ status: 404, headers: { 'content-type': 'text/plain' } })}\nblocked by the conformance harness`,
      });
    });
    await page.routeWebSocket(
      (url) => isOutside(url),
      (socket) => {
        const url = new URL(socket.url());
        noteOutside({ host: url.host, via: 'websocket', method: 'GET', path: url.pathname });
        socket.close();
      },
    );

    // Notices disappear after a few seconds; keep their text for the report.
    await page.addInitScript(() => {
      const seen: string[] = [];
      (window as unknown as { __conformanceNotices: string[] }).__conformanceNotices = seen;
      const start = (): void => {
        new MutationObserver((records) => {
          for (const record of records) {
            for (const node of Array.from(record.addedNodes)) {
              if (!(node instanceof HTMLElement)) continue;
              const notices = node.matches('.notice') ? [node] : Array.from(node.querySelectorAll<HTMLElement>('.notice'));
              for (const notice of notices) seen.push((notice.textContent ?? '').trim().slice(0, 300));
            }
          }
        }).observe(document.documentElement, { childList: true, subtree: true });
      };
      if (document.documentElement) start();
      else document.addEventListener('readystatechange', start, { once: true });
    });
  }

  /** Opens the app and waits until the workspace is ready and the plugins had time to settle. */
  async boot(): Promise<void> {
    await this.page.goto('/');
    await this.waitForReady();
  }

  async waitForReady(): Promise<void> {
    await this.page.waitForFunction(() => (window as any).app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 });
    // `onLayoutReady` callbacks are drained one per task after the flag flips.
    await this.page.waitForFunction(() => (window as any).app?.workspace?.layoutReadyCallbacksDone !== false, undefined, { timeout: 30_000 }).catch(() => {});
    await this.page.waitForTimeout(500);
  }

  /** Reloads the page the way a user would (same storage, same vault). */
  async reload(): Promise<void> {
    await this.page.reload();
    await this.waitForReady();
  }

  /**
   * Runs one assertion block and records the outcome under `name`. A failure is recorded and the
   * scenario goes on, so the report shows every check of a plugin, not only the first broken one.
   */
  async check(name: string, body: () => Promise<void>): Promise<boolean> {
    try {
      await body();
      this.result.checks.push({ name, status: 'pass' });
      return true;
    } catch (error) {
      this.result.checks.push({ name, status: 'fail', detail: firstLine(error) });
      await this.shot(`FAILED ${name}`).catch(() => {});
      return false;
    }
  }

  /**
   * Runs a check that is known to fail for the stated reason. The failure is recorded with its first
   * error and the reason; the scenario goes on and the run does not fail because of it.
   */
  async known(name: string, reason: string, body: () => Promise<void>): Promise<boolean> {
    try {
      await body();
      this.result.checks.push({ name, status: 'pass', detail: `expected to fail (${reason}) but passed` });
      return true;
    } catch (error) {
      this.result.checks.push({ name, status: 'known', detail: `${firstLine(error)} — ${reason}` });
      await this.shot(`KNOWN ${name}`).catch(() => {});
      return false;
    }
  }

  /** Records a check that cannot run because something outside this unit is missing. */
  blocked(name: string, reason: string): void {
    this.result.checks.push({ name, status: 'blocked', detail: reason });
  }

  /** Removes the pictures an earlier run of this scenario left for this profile. */
  async clearShots(): Promise<void> {
    const dir = path.join(RESULTS_DIR, this.options.name);
    const prefix = `${this.testInfo.project.name}-`;
    for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
      if (name.startsWith(prefix) && name.endsWith('.png')) await fs.rm(path.join(dir, name), { force: true });
    }
  }

  /** Saves a screenshot under test-results/conformance/<scenario>/<project>-NN-<name>.png. */
  async shot(name: string): Promise<string> {
    this.shots += 1;
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
    const file = path.join(RESULTS_DIR, this.options.name, `${this.testInfo.project.name}-${String(this.shots).padStart(2, '0')}-${slug}.png`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    // Sheets, dialogs and drawers slide in; the picture is of where they come to rest.
    await this.page.waitForTimeout(350);
    await this.page.screenshot({ path: file });
    return file;
  }

  /** The text of a vault file as it is on the server's disk. */
  async read(vaultPath: string): Promise<string> {
    return fs.readFile(path.join(this.vaultDir, vaultPath), 'utf8');
  }

  async exists(vaultPath: string): Promise<boolean> {
    return existsSync(path.join(this.vaultDir, vaultPath));
  }

  /** Changes a file behind the app's back, as another device or an agent would. */
  async writeOutside(vaultPath: string, text: string): Promise<void> {
    const file = path.join(this.vaultDir, vaultPath);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
  }

  /** Opens a note in the active tab in the given mode. */
  async openNote(vaultPath: string, mode: 'source' | 'preview' = 'preview', source = false): Promise<void> {
    await this.page.evaluate(
      async ([file, viewMode, sourceMode]) => {
        const app = (window as any).app;
        await app.workspace.openLinkText(file, '', false, { state: { mode: viewMode, source: sourceMode } });
      },
      [vaultPath, mode, source] as const,
    );
  }

  /**
   * Presses a plugin's ribbon button. On the tablet and desktop layout the ribbon is a strip on the
   * left edge; on a phone its actions are in the menu of the bottom bar.
   */
  async ribbon(title: string): Promise<void> {
    const { page } = this;
    if (this.isPhone) {
      await page.locator('.mobile-navbar-action-menu .clickable-icon').tap();
      const item = page.locator('.menu .menu-item', { hasText: title });
      await expect(item).toBeVisible();
      await item.tap();
    } else {
      const button = page.locator(`.side-dock-ribbon-action[aria-label="${title}"]`);
      await expect(button).toBeVisible();
      await button.click();
    }
  }

  /** Runs a command the way the command palette does. */
  async command(id: string): Promise<boolean> {
    return this.page.evaluate((commandId) => (window as any).app.commands.executeCommandById(commandId), id);
  }

  /** Collects the end state and writes the scenario's result file. Returns the failed checks. */
  async finish(): Promise<CheckResult[]> {
    const { page, result } = this;
    const state = await page
      .evaluate(() => {
        const app = (window as any).app;
        const errors: Record<string, string> = {};
        const raw = app?.plugins?.loadErrors ?? {};
        const entries: Array<[string, unknown]> = raw instanceof Map ? Array.from(raw.entries()) : Object.entries(raw);
        for (const [id, error] of entries) errors[id] = String((error as any)?.message ?? error);
        return {
          loaded: Object.keys(app?.plugins?.plugins ?? {}),
          loadErrors: errors,
          notices: (window as any).__conformanceNotices ?? [],
        };
      })
      .catch(() => null);
    if (state) {
      result.loaded = state.loaded;
      result.loadErrors = state.loadErrors;
      result.notices = Array.from(new Set(state.notices as string[]));
    }
    const record = (name: string, problems: string[]): void => {
      result.checks.push(problems.length ? { name, status: 'fail', detail: problems[0]!.slice(0, 400) } : { name, status: 'pass' });
    };
    const missing = result.plugins.filter((plugin) => !result.loaded.includes(plugin.id)).map((plugin) => `${plugin.id} is not loaded`);
    record('every installed plugin is loaded, with no load error', [...Object.entries(result.loadErrors).map(([id, message]) => `${id}: ${message}`), ...missing]);
    record('no uncaught page error', result.pageErrors);
    record('no unexpected console error', result.consoleErrors);
    record('no failed request to the server', [...result.failedRequests, ...result.httpErrors]);
    await fs.mkdir(RESULTS_DIR, { recursive: true });
    await fs.writeFile(path.join(RESULTS_DIR, `${result.scenario}.${result.project}.json`), JSON.stringify(result, null, 2));
    return result.checks.filter((check) => check.status === 'fail');
  }
}

interface Fixtures {
  /** Prepares a vault, starts a server on it, opens the app and returns the running scenario. */
  open: (options: ScenarioOptions) => Promise<Scenario>;
}

export const test = base.extend<Fixtures>({
  open: async ({ page, baseURL }, use, testInfo) => {
    const origin = baseURL ?? 'http://127.0.0.1:14707';
    const port = Number(new URL(origin).port);
    let server: Server | null = null;
    let scenario: Scenario | null = null;
    await use(async (options) => {
      if (scenario) throw new Error('one scenario per test');
      const reason = missingBundles(options.plugins, options.theme);
      // The list reporter shows a skipped test without its reason.
      if (reason !== null) console.warn(`[conformance] ${options.name} (${testInfo.project.name}) skipped: ${reason}`);
      testInfo.skip(reason !== null, reason ?? '');
      const { vaultDir, installed } = await prepareVault(options);
      server = await startServer(port, vaultDir);
      const { appId } = (await (await fetch(`${origin}/api/health`)).json()) as { appId: string };
      // Community plugins run only on a device that has left restricted mode.
      await page.addInitScript((key) => localStorage.setItem(key, 'true'), `enable-plugin-${appId}`);
      scenario = new Scenario(page, options, vaultDir, installed, testInfo, origin);
      await scenario.clearShots();
      await scenario.attach();
      await scenario.boot();
      return scenario;
    });
    let failed: CheckResult[] = [];
    try {
      if (scenario) failed = await (scenario as Scenario).finish();
    } finally {
      await page.close().catch(() => {});
      if (server) await stopServer(server);
    }
    expect(failed.map((check) => `${check.name}: ${check.detail ?? ''}`), 'failed checks').toEqual([]);
  },
});
