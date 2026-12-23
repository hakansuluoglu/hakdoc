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
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vaultFiles from './tour-vault.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const OUT = path.resolve(ROOT, 'test-results/tour');
const MINIMAL_CSS = path.resolve(HERE, '../../../../.research/themes/Minimal/theme.css');
const ONLY = (process.env.TOUR_ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const NOTE = 'Garden/Roof garden log.md';
const PLAN = 'Garden/Watering plan.md';
const LONG = 'Garden/A deliberately long file name that has to be cut off somewhere in the sidebar, revision 14 (final, really final).md';
const BALCONY = 'Garden/Balcony redesign.md';
const BASIL = 'Garden/Plants/Basil.md';
const CALENDAR = 'Garden/Seedling calendar.md';

/** What the side panes start with; the layout is saved on the server, so a step sets them itself. */
const PANE_DEFAULTS: Record<string, Record<string, unknown>> = {
  outline: { followCursor: false, showSearch: false, searchQuery: '' },
  backlink: { collapseAll: false, extraContext: false, sortOrder: 'alphabetical', showSearch: false, searchQuery: '', backlinkCollapsed: false, unlinkedCollapsed: true },
  'outgoing-link': { linksCollapsed: false, unlinkedCollapsed: true },
  tag: { sortOrder: 'frequency', useHierarchy: true, showSearch: false, searchQuery: '' },
  'all-properties': { sortOrder: 'frequency', showSearch: false, searchQuery: '' },
  search: { query: '', matchingCase: false, explainSearch: false, collapseAll: false, extraContext: false, sortOrder: 'alphabetical' },
};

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
// A conversation with the agent needs a model on the server, and the tour's own server has none (its
// first screen is photographed). A second server is started for it, as test/e2e/agent-pane.spec.ts
// does: its "model provider" is a local stand-in that plays back scripted replies in the Chat
// Completions format. No real model is ever called: every provider key is taken out of its environment.
// ---------------------------------------------------------------------------------------------

type Reply = { text: string } | { tool: { name: string; args: unknown } };

interface AgentServer {
  base: string;
  script(...replies: Reply[]): void;
}

let agentServer: Promise<AgentServer> | null = null;
const stops: Array<() => Promise<void>> = [];

test.afterAll(async () => {
  for (const stop of stops.splice(0).reverse()) await stop().catch(() => {});
  agentServer = null;
});

async function startStandIn(): Promise<{ url: string; script: AgentServer['script'] }> {
  const queue: Reply[] = [];
  const chunk = (delta: Record<string, unknown>, finish: string | null = null): string => `data: ${JSON.stringify({ id: 'tour', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  let calls = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'stand-in-model' }] }));
        return;
      }
      const reply = queue.shift() ?? { text: 'Done.' };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if ('tool' in reply) {
        res.write(chunk({ tool_calls: [{ index: 0, id: `call_${++calls}`, type: 'function', function: { name: reply.tool.name, arguments: JSON.stringify(reply.tool.args) } }] }));
        res.write(chunk({}, 'tool_calls'));
      } else {
        res.write(chunk({ role: 'assistant', content: '' }));
        for (const piece of reply.text.match(/[\s\S]{1,16}/g) ?? []) res.write(chunk({ content: piece }));
        res.write(chunk({}, 'stop'));
      }
      res.write(`data: ${JSON.stringify({ id: 'tour', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 1200, completion_tokens: 40, total_tokens: 1240 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  stops.push(() => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  }));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, script: (...replies) => void queue.push(...replies) };
}

/** The second server, on a vault of its own: the fixture vault and the tour's notes, without the community plugin. */
function agentServerOnce(): Promise<AgentServer> {
  agentServer ??= (async () => {
    const standIn = await startStandIn();
    const base = await realpath(await mkdtemp(path.join(tmpdir(), 'hakdoc-tour-agent-')));
    stops.push(() => rm(base, { recursive: true, force: true }));
    const vault = path.join(base, 'Field notes');
    await cp(path.join(ROOT, 'test/fixtures/vault'), vault, { recursive: true });
    for (const [name, text] of Object.entries(vaultFiles as Record<string, string | null>)) {
      if (name.startsWith('.obsidian/plugins/') || name === '.obsidian/community-plugins.json') continue;
      const target = path.join(vault, name);
      if (name.endsWith('/')) await mkdir(target, { recursive: true });
      else {
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, text ?? '');
      }
    }
    await mkdir(path.join(base, 'data'), { recursive: true });
    const env: NodeJS.ProcessEnv = { ...process.env, HAKDOC_PORT: '0', HAKDOC_HOST: '127.0.0.1', HAKDOC_VAULT: vault, HAKDOC_DATA_DIR: path.join(base, 'data'), OPENAI_BASE_URL: standIn.url, HAKDOC_OPENAI_MODEL: 'stand-in-model' };
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'HAKDOC_AGENT_PROVIDER', 'HAKDOC_AGENT_MODEL', 'HAKDOC_AGENT_ENABLED', 'HAKDOC_MCP', 'HAKDOC_MCP_TOKEN', 'HAKDOC_MCP_WRITES']) delete env[name];
    const child: ChildProcess = spawn(process.execPath, [path.join(ROOT, 'dist/server/index.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    stops.push(
      () =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null) return resolve();
          child.once('exit', () => resolve());
          child.kill('SIGTERM');
          setTimeout(() => child.kill('SIGKILL'), 5000).unref();
        }),
    );
    const port = await new Promise<number>((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error(`the agent server did not start:\n${output}`)), 60_000);
      const read = (data: Buffer): void => {
        output += data.toString('utf8');
        const match = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output);
        if (match) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      };
      child.stdout?.on('data', read);
      child.stderr?.on('data', read);
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`the agent server exited with ${code}:\n${output}`));
      });
    });
    return { base: `http://127.0.0.1:${port}`, script: standIn.script };
  })();
  return agentServer;
}

/** Installs the public Minimal theme into the vault of the page's server (the theme never enters the repository). */
async function useMinimal(page: Page, css: string): Promise<void> {
  await page.evaluate(async (text) => {
    const app = (window as unknown as AppWindow).app;
    await app.vault.adapter.mkdir(`${app.vault.configDir}/themes/Minimal`).catch(() => {});
    await app.vault.adapter.write(`${app.vault.configDir}/themes/Minimal/theme.css`, text);
    await app.vault.adapter.write(`${app.vault.configDir}/themes/Minimal/manifest.json`, JSON.stringify({ name: 'Minimal', version: '0.0.0', minAppVersion: '0.16.0' }));
    await app.customCss.readThemes();
    app.customCss.setTheme('Minimal');
    await app.customCss.loadTheme?.();
  }, css);
}

// ---------------------------------------------------------------------------------------------
// The guide
// ---------------------------------------------------------------------------------------------

class Tour {
  readonly report: Report;
  readonly dir: string;
  private current = '';
  /** Set while a step cuts the connection on purpose: the browser reports every refused request. */
  offline = false;

  constructor(
    readonly page: Page,
    readonly project: string,
    readonly variant: string,
  ) {
    this.dir = path.join(OUT, project, variant);
    fs.rmSync(this.dir, { recursive: true, force: true });
    fs.mkdirSync(this.dir, { recursive: true });
    this.report = { project, variant, shots: [], unreached: [], errors: [], checks: {} };
    this.watch(page);
  }

  /** Page errors and console errors of a page of the tour end up in the report. */
  watch(page: Page): void {
    page.on('pageerror', (error) => this.report.errors.push(`${this.current}: pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      if (this.offline && message.text().includes('ERR_INTERNET_DISCONNECTED')) return;
      this.report.errors.push(`${this.current}: console: ${message.text()}`);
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

  async shot(name: string, on: Page = this.page): Promise<void> {
    await on.waitForTimeout(250);
    await on.screenshot({ path: path.join(this.dir, `${name}.png`), animations: 'disabled' });
    this.report.shots.push(`${name}.png`);
  }

  /** Writes the class tree under `selector`, for reading the real DOM next to its picture. */
  async dom(name: string, selector: string, on: Page = this.page): Promise<void> {
    const text = await on.evaluate((sel) => {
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

  /** A finger held on an element until it gives way (the phone's right click), then lifted. */
  async longPress(target: Locator): Promise<void> {
    const el = target.first();
    await el.waitFor({ state: 'visible', timeout: 5000 });
    await el.evaluate((node) => node.scrollIntoView({ block: 'center' }));
    // A drawer that is still sliding in carries its rows with it.
    await this.page.waitForTimeout(350);
    const box = (await el.boundingBox())!;
    const cdp = await this.page.context().newCDPSession(this.page);
    const point = { x: Math.round(box.x + Math.min(60, box.width / 2)), y: Math.round(box.y + box.height / 2) };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await this.page.waitForTimeout(650);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    await this.page.waitForTimeout(300);
  }

  /** The menu of a row: the right button on the desktop, a held finger on the phone. */
  async menuOf(target: Locator): Promise<void> {
    if (this.phone) await this.longPress(target);
    else await target.first().click({ button: 'right' });
    await this.page.waitForSelector('.menu', { timeout: 4000 });
  }

  /** Runs a command by its id, as the command palette does. */
  async command(id: string): Promise<void> {
    const ran = await this.app((app, commandId) => app.commands.executeCommandById(commandId), id);
    if (ran === false) throw new Error(`the command ${id} is not available here`);
    await this.page.waitForTimeout(400);
  }

  /** Puts the caret after the last character of the note being edited. A click on the text could land on a link. */
  async caretAtEnd(): Promise<void> {
    await this.app((app) => {
      const editor = app.workspace.getLeaf(false).view.editor;
      const last = editor.lastLine();
      editor.focus();
      editor.setCursor({ line: last, ch: editor.getLine(last).length });
    });
    await this.page.waitForTimeout(150);
  }

  /** Brings a side pane on screen (its drawer opens, its tab is chosen), in the state given. */
  async pane(type: string, state: Record<string, unknown> = {}): Promise<Locator> {
    await this.app(
      async (app, arg) => {
        const leaf = app.workspace.getLeavesOfType(arg.type)[0];
        if (!leaf) throw new Error(`no pane of type ${arg.type}`);
        await app.workspace.revealLeaf(leaf);
        // The layout is saved on the server: an earlier visit may have left the pane in another state.
        if (Object.keys(arg.state).length) await leaf.setViewState({ type: arg.type, state: arg.state, active: true });
      },
      { type, state },
    );
    const pane = this.page.locator(`.workspace-leaf-content[data-type="${type}"]`);
    await pane.first().waitFor({ state: 'visible', timeout: 5000 });
    await this.page.waitForTimeout(500);
    return pane;
  }

  /** Chooses an item of the open menu. */
  async choose(label: string): Promise<void> {
    const item = this.page.locator('.menu .menu-item', { hasText: label });
    await this.press(item);
    if (!this.phone) return;
    // A tap that lands while the sheet is still settling after a long press can go unanswered
    // (seen on the file menu); a second tap is what a person would do.
    await this.page.waitForTimeout(600);
    if (await item.first().isVisible().catch(() => false)) await this.press(item);
  }

  /** Runs a ribbon action: its button on the desktop, the navigation bar's menu on the phone. */
  async ribbon(title: string): Promise<void> {
    if (this.phone) {
      await this.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await this.press(this.page.locator('.mobile-navbar-action-menu .clickable-icon'));
      await this.choose(title);
    } else {
      await this.press(this.page.locator(`.side-dock-ribbon-action[aria-label="${title}"]`));
    }
    await this.page.waitForTimeout(400);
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
      // The layout is saved on the server and outlives a variant: the files on show on the left, the
      // first pane on the right, whatever an earlier step showed.
      for (const split of [app.workspace.leftSplit, app.workspace.rightSplit]) {
        const panes: any[] = split?.children ?? [];
        const home = panes.find((leaf) => leaf.view?.getViewType?.() === 'file-explorer') ?? panes[0];
        if (home) split.selectTab?.(home);
      }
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
        await useMinimal(page, fs.readFileSync(MINIMAL_CSS, 'utf8'));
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

      // -- Core features ------------------------------------------------------------------------
      const row = (vaultPath: string): Locator => page.locator(`.nav-files-container .tree-item-self[data-path="${vaultPath}"]`);

      await tour.step('30-file-explorer', async () => {
        await tour.reset();
        // The note on screen is the active row.
        await tour.open(PLAN, 'preview');
        if (tour.phone) {
          await tour.press(page.locator('.workspace-leaf.mod-active .view-header .sidebar-toggle-button.mod-left'));
          await page.waitForTimeout(500);
        }
        const explorer = page.locator('.workspace-leaf-content[data-type="file-explorer"]');
        for (const folder of ['Garden', 'Garden/Plants', 'Garden/Seed swap', 'People']) {
          if ((await row(folder).getAttribute('aria-expanded')) !== 'true') await tour.press(row(folder));
          await page.waitForTimeout(150);
        }
        // The pointer off the tree, so no row shows a hover. The drawer brings the active row into view;
        // its top holds the open folders.
        if (tour.phone) await explorer.locator('.nav-files-container').evaluate((el) => el.scrollTo(0, 0));
        else await page.mouse.move(2, 2);
        await tour.shot('30-file-explorer');
        if (variant === 'dark') await tour.dom('file-explorer', '.workspace-leaf-content[data-type="file-explorer"]');
        await measure(tour, '30-file-explorer');
        // Hover and Alt-click have no touch counterpart: the phone shows the active row only.
        if (!tour.phone) {
          await row('Garden/Plants/Basil.md').hover();
          await tour.shot('30-file-explorer-hover');
          // Two rows chosen with Alt, as for moving them together.
          await row('Garden/Plants/Mint.md').click({ modifiers: ['Alt'] });
          await row('Garden/Plants/Pepper.md').click({ modifiers: ['Alt'] });
          await page.mouse.move(2, 2);
          await tour.shot('30-file-explorer-selected');
          await page.keyboard.press('Escape');
        }
        await tour.press(explorer.locator('.nav-action-button[aria-label="Change sort order"]'));
        await page.waitForSelector('.menu', { timeout: 4000 });
        await tour.shot('30-file-explorer-sort-menu');
        await page.keyboard.press('Escape');
        await tour.calm();
        // A phone has no Escape key: the button that opened the menu keeps no keyboard focus ring.
        if (tour.phone) await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

        await tour.menuOf(row('Garden/Plants'));
        await tour.shot('30-file-explorer-folder-menu');
        await measure(tour, '30-file-explorer-folder-menu');
        await page.keyboard.press('Escape');
        await tour.calm();

        await tour.menuOf(row(BALCONY));
        await tour.shot('30-file-explorer-file-menu');
        await measure(tour, '30-file-explorer-file-menu');
        await tour.choose('Rename…');
        await page.waitForSelector('.nav-files-container .tree-item-self.is-being-renamed', { timeout: 4000 });
        // The whole name is selected: typing replaces it. Escape drops the edit again.
        await page.keyboard.type('Balcony plan for 2027');
        if (!tour.phone) await page.mouse.move(2, 2);
        await tour.shot('30-file-explorer-rename');
        await page.keyboard.press('Escape');
        await expect(row(BALCONY)).toBeVisible();

        await tour.menuOf(row(BALCONY));
        await tour.choose('Move file to…');
        await page.waitForSelector('.prompt .suggestion-item', { timeout: 4000 });
        await page.keyboard.type('gar');
        await page.waitForTimeout(300);
        await tour.shot('30-file-explorer-move');
        if (variant === 'dark') await tour.dom('file-explorer-move', '.modal-container');
        await measure(tour, '30-file-explorer-move');
        await page.keyboard.press('Escape');
        await tour.calm();
        // The tree as a fresh start has it.
        const collapse = explorer.locator('.nav-action-button[aria-label="Collapse all"]');
        if (await collapse.isVisible().catch(() => false)) await tour.press(collapse);
      });

      await tour.step('31-bookmarks', async () => {
        await tour.reset();
        await tour.open(BALCONY, 'preview');
        const pane = await tour.pane('bookmarks');
        await tour.shot('31-bookmarks');
        if (variant === 'dark') await tour.dom('bookmarks', '.workspace-leaf-content[data-type="bookmarks"]');
        await measure(tour, '31-bookmarks');
        await tour.menuOf(pane.locator('.tree-item[data-path="Garden/Watering plan.md#Schedule"] > .tree-item-self'));
        await tour.shot('31-bookmarks-menu');
        await page.keyboard.press('Escape');
        await tour.calm();
        // Empty: the list taken away for the picture and given back.
        const saved = await tour.app((app) => JSON.stringify(app.internalPlugins.plugins.bookmarks.instance.items));
        try {
          await tour.app((app) => {
            const bookmarks = app.internalPlugins.plugins.bookmarks.instance;
            bookmarks.items.splice(0, bookmarks.items.length);
            bookmarks.changed();
          });
          await page.waitForSelector('.bookmarks-pane-empty', { timeout: 4000 });
          await tour.shot('31-bookmarks-empty');
        } finally {
          await tour.app((app, json) => {
            const bookmarks = app.internalPlugins.plugins.bookmarks.instance;
            bookmarks.items.splice(0, bookmarks.items.length, ...JSON.parse(json));
            bookmarks.changed();
          }, saved);
        }
      });

      await tour.step('32-quick-switcher', async () => {
        await tour.reset();
        // Recent files come first in an empty switcher.
        await tour.open(BASIL, 'preview');
        await tour.open(PLAN, 'preview');
        await tour.open(BALCONY, 'preview');
        if (tour.phone) await tour.press(page.locator('.mobile-navbar-action-quick-switcher'));
        else await tour.ribbon('Open quick switcher');
        const prompt = page.locator('.prompt.mod-quick-switcher');
        await prompt.locator('.suggestion-item').first().waitFor({ timeout: 4000 });
        await tour.shot('32-quick-switcher');
        if (variant === 'dark') await tour.dom('quick-switcher', '.modal-container');
        await measure(tour, '32-quick-switcher');
        await page.keyboard.type('plan');
        await prompt.locator('.suggestion-highlight').first().waitFor({ timeout: 4000 });
        await tour.shot('32-quick-switcher-query');
        await measure(tour, '32-quick-switcher-query');
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('Greenhouse heater');
        await prompt.locator('.suggestion-item.mod-create').waitFor({ timeout: 4000 });
        await tour.shot('32-quick-switcher-create');
        await page.keyboard.press('Escape');
      });

      await tour.step('33-command-palette', async () => {
        await tour.reset();
        await tour.open(BALCONY, 'live');
        const pinned = await tour.app((app) => app.internalPlugins.getPluginById('command-palette').instance.pinned.slice());
        try {
          await tour.app((app) => app.internalPlugins.getPluginById('command-palette').instance.setPinned(['graph:open', 'daily-notes']));
          if (tour.phone) await tour.command('command-palette:open');
          else await tour.ribbon('Open command palette');
          const prompt = page.locator('.prompt.mod-command-palette');
          await prompt.locator('.suggestion-item').first().waitFor({ timeout: 4000 });
          await tour.shot('33-command-palette');
          if (variant === 'dark') await tour.dom('command-palette', '.modal-container');
          await measure(tour, '33-command-palette');
          // Commands with a hotkey show it.
          await page.keyboard.type('open');
          await page.waitForTimeout(300);
          await tour.shot('33-command-palette-query');
          await page.keyboard.press('ControlOrMeta+a');
          await page.keyboard.type('qqzx');
          await page.waitForTimeout(300);
          await tour.shot('33-command-palette-no-match');
          await page.keyboard.press('Escape');
        } finally {
          await tour.app((app, list) => app.internalPlugins.getPluginById('command-palette').instance.setPinned(list), pinned);
        }
      });

      await tour.step('34-search', async () => {
        await tour.reset();
        await tour.open(BALCONY, 'preview');
        const pane = await tour.pane('search', PANE_DEFAULTS.search);
        const input = pane.locator('input[type="search"]');
        const query = async (text: string): Promise<void> => {
          await tour.press(input);
          await page.keyboard.press('ControlOrMeta+a');
          await page.keyboard.type(text);
          await page.keyboard.press('Enter');
          await page.waitForTimeout(700);
        };
        try {
          // The empty field offers the operators and the recent searches.
          await tour.shot('34-search-empty');
          await query('watering');
          await pane.locator('.search-result-file-matched-text').first().waitFor({ timeout: 6000 });
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await tour.shot('34-search');
          if (variant === 'dark') await tour.dom('search', '.workspace-leaf-content[data-type="search"]');
          await measure(tour, '34-search');
          // The options: match case on, more context, then everything collapsed.
          await tour.press(pane.locator('.search-row > .clickable-icon[aria-label="Search settings"]'));
          await tour.press(pane.locator('.input-right-decorator[aria-label="Match case"]'));
          await tour.press(pane.locator('.search-params .checkbox-container[aria-label="Show more context"]'));
          await page.waitForTimeout(600);
          await tour.shot('34-search-options');
          await measure(tour, '34-search-options');
          await tour.press(pane.locator('.search-params .checkbox-container[aria-label="Collapse results"]'));
          await page.waitForTimeout(500);
          await tour.shot('34-search-collapsed');
          await tour.press(pane.locator('.search-params .checkbox-container[aria-label="Collapse results"]'));
          await tour.press(pane.locator('.search-params .checkbox-container[aria-label="Show more context"]'));
          await tour.press(pane.locator('.input-right-decorator[aria-label="Match case"]'));
          await tour.press(pane.locator('.search-row > .clickable-icon[aria-label="Search settings"]'));
          // Operators.
          await query('tag:#plant/herb');
          await pane.locator('.search-result-file-title').first().waitFor({ timeout: 6000 });
          await tour.shot('34-search-tag');
          await query('path:Garden/Plants harvested');
          await pane.locator('.search-result-file-title').first().waitFor({ timeout: 6000 });
          await tour.shot('34-search-path');
          // The menu of the result count (the sort order is a native list the screenshot cannot show open).
          await tour.press(pane.locator('.search-results-result-count'));
          await page.waitForSelector('.menu', { timeout: 4000 });
          await tour.shot('34-search-menu');
          await page.keyboard.press('Escape');
          await tour.calm();
          await query('greenhouse heater');
          await pane.locator('.search-empty-state').waitFor({ timeout: 6000 });
          await tour.shot('34-search-none');
        } finally {
          await tour.app((app, state) => app.workspace.getLeavesOfType('search')[0]?.setViewState({ type: 'search', state }), PANE_DEFAULTS.search);
        }
      });

      await tour.step('35-backlinks', async () => {
        await tour.reset();
        await tour.open(PLAN, 'preview');
        const pane = await tour.pane('backlink', PANE_DEFAULTS.backlink);
        try {
          await pane.locator('.search-result-file-match').first().waitFor({ timeout: 6000 });
          await tour.shot('35-backlinks');
          if (variant === 'dark') await tour.dom('backlinks', '.workspace-leaf-content[data-type="backlink"]');
          await measure(tour, '35-backlinks');
          await tour.press(pane.getByRole('button', { name: 'Unlinked mentions' }));
          const unlinked = pane.locator('.search-result-container').nth(1).locator('.search-result-file-match');
          await unlinked.first().waitFor({ timeout: 6000 });
          // The link button shows on hover; a touch screen shows it always, under the section brought up.
          if (tour.phone) await pane.getByRole('button', { name: 'Unlinked mentions' }).evaluate((el) => el.scrollIntoView({ block: 'start' }));
          else await unlinked.first().hover();
          await tour.shot('35-backlinks-unlinked');
          await measure(tour, '35-backlinks-unlinked');
          await tour.press(pane.getByRole('button', { name: 'Collapse results' }));
          await page.waitForTimeout(400);
          await tour.shot('35-backlinks-collapsed');
        } finally {
          await tour.app((app, state) => app.workspace.getLeavesOfType('backlink')[0]?.setViewState({ type: 'backlink', state }), PANE_DEFAULTS.backlink);
        }
        // Under the note itself.
        await tour.reset();
        await tour.open(PLAN, 'preview');
        await tour.command('backlink:toggle-backlinks-in-document');
        try {
          const footer = page.locator('.workspace-leaf.mod-active .embedded-backlinks');
          await footer.locator('.tree-item-self').first().waitFor({ timeout: 6000 });
          // The matches are drawn once they come on screen: on the phone the note is taller than the screen.
          await footer.evaluate((el, block) => el.scrollIntoView({ block: block as ScrollLogicalPosition }), tour.phone ? 'center' : 'end');
          await footer.locator('.search-result-file-match').first().waitFor({ timeout: 6000 });
          await footer.evaluate((el, block) => el.scrollIntoView({ block: block as ScrollLogicalPosition }), tour.phone ? 'center' : 'end');
          await tour.shot('35-backlinks-in-document');
        } finally {
          await tour.command('backlink:toggle-backlinks-in-document');
        }
      });

      await tour.step('36-outgoing-links', async () => {
        await tour.reset();
        await tour.open(BALCONY, 'preview');
        const pane = await tour.pane('outgoing-link', PANE_DEFAULTS['outgoing-link']);
        try {
          await pane.locator('.outgoing-link-item').first().waitFor({ timeout: 6000 });
          await tour.shot('36-outgoing-links');
          if (variant === 'dark') await tour.dom('outgoing-links', '.workspace-leaf-content[data-type="outgoing-link"]');
          await measure(tour, '36-outgoing-links');
          await tour.press(pane.getByRole('button', { name: 'Unlinked mentions' }));
          await pane.locator('.search-result-container').nth(1).locator('.search-result-file-match').first().waitFor({ timeout: 6000 });
          await tour.shot('36-outgoing-links-unlinked');
        } finally {
          await tour.app((app, state) => app.workspace.getLeavesOfType('outgoing-link')[0]?.setViewState({ type: 'outgoing-link', state }), PANE_DEFAULTS['outgoing-link']);
        }
      });

      await tour.step('37-outline', async () => {
        await tour.reset();
        await tour.open(BALCONY, 'preview');
        const pane = await tour.pane('outline', PANE_DEFAULTS.outline);
        const rows = pane.locator('.tree-item-self');
        try {
          await rows.first().waitFor({ timeout: 6000 });
          await tour.shot('37-outline');
          if (variant === 'dark') await tour.dom('outline', '.workspace-leaf-content[data-type="outline"]');
          await measure(tour, '37-outline');
          await tour.press(rows.filter({ hasText: /^Layout$/ }).locator('.collapse-icon'));
          await page.waitForTimeout(300);
          await tour.shot('37-outline-collapsed');
          await tour.menuOf(rows.filter({ hasText: /^Budget$/ }));
          await tour.shot('37-outline-menu');
          await page.keyboard.press('Escape');
          await tour.calm();
          await tour.press(pane.getByRole('button', { name: 'Show search filter' }));
          await tour.press(pane.getByRole('searchbox'));
          await page.keyboard.type('the');
          await page.waitForTimeout(400);
          await tour.shot('37-outline-search');
        } finally {
          await tour.app((app, state) => app.workspace.getLeavesOfType('outline')[0]?.setViewState({ type: 'outline', state }), PANE_DEFAULTS.outline);
        }
      });

      await tour.step('38-tags', async () => {
        await tour.reset();
        await tour.open(BASIL, 'preview');
        const pane = await tour.pane('tag', PANE_DEFAULTS.tag);
        try {
          await pane.locator('.tree-item-self').first().waitFor({ timeout: 6000 });
          await tour.shot('38-tags');
          if (variant === 'dark') await tour.dom('tags', '.workspace-leaf-content[data-type="tag"]');
          await measure(tour, '38-tags');
          await tour.press(pane.getByRole('button', { name: 'Change sort order' }));
          await page.waitForSelector('.menu', { timeout: 4000 });
          await tour.shot('38-tags-sort-menu');
          await tour.choose('Tag name (A to Z)');
          await page.waitForTimeout(400);
          await tour.shot('38-tags-sorted');
        } finally {
          await tour.app((app, state) => app.workspace.getLeavesOfType('tag')[0]?.setViewState({ type: 'tag', state }), PANE_DEFAULTS.tag);
        }
      });

      await tour.step('39-properties', async () => {
        await tour.reset();
        await tour.open(NOTE, 'preview');
        const all = await tour.pane('all-properties', PANE_DEFAULTS['all-properties']);
        await all.locator('.tree-item-self').first().waitFor({ timeout: 6000 });
        await tour.shot('39-properties-all');
        if (variant === 'dark') await tour.dom('properties-all', '.workspace-leaf-content[data-type="all-properties"]');
        await measure(tour, '39-properties-all');
        await tour.menuOf(all.locator('.tree-item-self[data-property="bed"]'));
        await tour.shot('39-properties-all-menu');
        await tour.choose('Rename…');
        const dialog = page.locator('.modal-container .modal');
        // Typed as a person would, so the caret sits after the new name.
        await dialog.getByRole('textbox', { name: 'New name' }).focus();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('garden bed');
        await tour.shot('39-properties-all-rename');
        await measure(tour, '39-properties-all-rename');
        await page.keyboard.press('Escape');
        await tour.calm();
        await tour.reset();
        await tour.open(NOTE, 'preview');
        const own = await tour.pane('file-properties');
        await own.locator('.metadata-property').first().waitFor({ timeout: 6000 });
        await tour.shot('39-properties-file');
        if (variant === 'dark') await tour.dom('properties-file', '.workspace-leaf-content[data-type="file-properties"]');
        await measure(tour, '39-properties-file');
      });

      await tour.step('40-page-preview', async () => {
        await tour.reset();
        await tour.open(BASIL, 'preview');
        const links = page.locator('.workspace-leaf.mod-active .markdown-preview-view a.internal-link');
        const popover = page.locator('.popover.hover-popover');
        if (tour.phone) {
          // A tap follows the link; a long press shows the preview as a sheet.
          await tour.longPress(links.filter({ hasText: 'Schedule' }));
          await page.waitForSelector('.modal.mod-page-preview', { timeout: 4000 });
          await page.waitForTimeout(300);
          await tour.shot('40-page-preview-heading');
          await measure(tour, '40-page-preview-heading');
          await page.keyboard.press('Escape');
          return;
        }
        await links.filter({ hasText: 'tomatoes' }).hover();
        await popover.locator('.markdown-embed.is-loaded').first().waitFor({ timeout: 5000 });
        await tour.shot('40-page-preview');
        if (variant === 'dark') await tour.dom('page-preview', '.popover.hover-popover');
        // Away from the link and the popover, so that it closes the way it would for a user.
        await page.mouse.move(700, 880);
        await expect(popover).toHaveCount(0);
        await links.filter({ hasText: 'Schedule' }).hover();
        await popover.locator('.markdown-embed.is-loaded').first().waitFor({ timeout: 5000 });
        await tour.shot('40-page-preview-heading');
        await page.mouse.move(700, 880);
        await expect(popover).toHaveCount(0);
      });

      await tour.step('41-graph', async () => {
        await tour.reset();
        await tour.ribbon('Open graph view');
        const canvas = page.locator('.workspace-leaf.mod-active canvas.graph-view-canvas');
        await canvas.waitFor({ timeout: 6000 });
        // The layout comes to rest before the picture.
        const settled = (type: string): Promise<unknown> =>
          page.waitForFunction((viewType) => {
            const view = (window as unknown as AppWindow).app.workspace.getLeavesOfType(viewType)[0]?.view;
            return !!view?.model && view.model.nodes.length > 0 && !view.layoutActive;
          }, type, { timeout: 20_000 });
        await settled('graph');
        const leaf = page.locator('.workspace-leaf.mod-active');
        const panel = leaf.locator('.graph-controls');
        // The settings panel: open by default on the desktop, closed on the phone.
        if (tour.phone) {
          await tour.shot('41-graph');
          await tour.press(leaf.locator('.graph-controls-button.mod-open'));
        } else {
          await tour.press(leaf.locator('.graph-controls-button.mod-close'));
          // The pointer off the buttons, so no tooltip covers the graph.
          await page.mouse.move(2, 2);
          await page.waitForTimeout(300);
          await tour.shot('41-graph');
          await tour.press(leaf.locator('.graph-controls-button.mod-open'));
          await page.mouse.move(2, 2);
        }
        await page.waitForTimeout(300);
        await tour.shot('41-graph-settings');
        if (variant === 'dark') await tour.dom('graph', '.workspace-leaf.mod-active .view-content');
        await measure(tour, '41-graph-settings');
        const sections = ['mod-filter', 'mod-color-groups', 'mod-display', 'mod-forces'];
        try {
          for (const section of sections) await tour.press(panel.locator(`.graph-control-section.${section} .graph-control-section-header`));
          await page.waitForTimeout(300);
          await tour.pages('41-graph-settings-open', '.workspace-leaf.mod-active .graph-controls', 3);
          await measure(tour, '41-graph-settings-open');
        } finally {
          // Folded again, as the other variants expect to find them.
          for (const section of sections) {
            const header = panel.locator(`.graph-control-section.${section}:not(.is-collapsed) .graph-control-section-header`);
            if (await header.count()) await tour.press(header);
          }
          if (tour.phone) await tour.press(leaf.locator('.graph-controls-button.mod-close'));
        }
        // The local graph of one note, in the right drawer.
        await tour.reset();
        await tour.open(BALCONY, 'preview');
        await tour.press(page.locator('.workspace-leaf.mod-active .view-actions .view-action[aria-label="More options"]'));
        await tour.choose('Open local graph');
        try {
          await page.locator('.workspace-leaf-content[data-type="localgraph"] canvas.graph-view-canvas').waitFor({ timeout: 6000 });
          await settled('localgraph');
          await tour.shot('41-graph-local');
          await measure(tour, '41-graph-local');
        } finally {
          await tour.app((app) => app.workspace.detachLeavesOfType('localgraph'));
        }
      });

      await tour.step('42-note-tools', async () => {
        const moreOptions = async (): Promise<void> => {
          // On the phone the keyboard goes away first, as it does when the user taps outside the text.
          if (tour.phone) await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await tour.press(page.locator('.workspace-leaf.mod-active .view-actions .view-action[aria-label="More options"]'));
          await page.waitForSelector('.menu', { timeout: 4000 });
        };
        // The ways in: the ribbon on the desktop, the navigation bar's menu on the phone.
        await tour.reset();
        await tour.open(BALCONY, 'live');
        if (tour.phone) {
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await tour.press(page.locator('.mobile-navbar-action-menu .clickable-icon'));
          await page.waitForSelector('.menu', { timeout: 4000 });
          await tour.shot('42-note-tools-ribbon');
          await page.keyboard.press('Escape');
          await tour.calm();
        } else {
          await page.locator('.side-dock-ribbon-action[aria-label="Open today\'s daily note"]').hover();
          await page.waitForSelector('.tooltip', { timeout: 4000 });
          await tour.shot('42-note-tools-ribbon');
          await page.mouse.move(2, 2);
        }

        // Templates: the chooser lists the notes of the template folder.
        await tour.caretAtEnd();
        await tour.ribbon('Insert template');
        const prompt = page.locator('.modal-container .prompt');
        await prompt.locator('.suggestion-item').first().waitFor({ timeout: 4000 });
        await tour.shot('42-note-tools-template-chooser');
        if (variant === 'dark') await tour.dom('note-tools-template-chooser', '.modal-container');
        await measure(tour, '42-note-tools-template-chooser');
        await page.keyboard.press('Escape');
        await tour.calm();

        // Note composer: merge the note into another, extract a heading into a note of its own.
        await moreOptions();
        await tour.choose('Merge entire file with...');
        await prompt.locator('.suggestion-item').first().waitFor({ timeout: 4000 });
        await page.keyboard.type('pla');
        await page.waitForTimeout(300);
        await tour.shot('42-note-tools-merge-with');
        await page.keyboard.press('Escape');
        await tour.calm();
        await tour.app((app) => {
          const view = app.workspace.getLeaf(false).view;
          const line = view.editor.getValue().split('\n').indexOf('## Budget');
          view.editor.focus();
          view.editor.setCursor({ line, ch: 3 });
        });
        await page.waitForTimeout(300);
        // The editor's own menu on a heading line; a tab's "More options" offers the same by touch.
        if (tour.phone) await moreOptions();
        else await page.locator('.workspace-leaf.mod-active .cm-line', { hasText: /^(## )?Budget$/ }).click({ button: 'right' });
        await page.waitForSelector('.menu', { timeout: 4000 });
        await tour.shot('42-note-tools-extract-menu');
        await tour.choose('Extract this heading...');
        await prompt.locator('.suggestion-item').first().waitFor({ timeout: 4000 });
        await tour.shot('42-note-tools-extract-heading');
        await page.keyboard.press('Escape');
        await tour.calm();

        // File recovery: two snapshots of a note and the changes since the first, then restored.
        await tour.reset();
        const original = await tour.app((app, file) => app.vault.adapter.read(file), CALENDAR);
        await tour.open(CALENDAR, 'live');
        const snapshots = (): Promise<number> => tour.app(async (app, file) => (await app.internalPlugins.plugins['file-recovery'].instance.store.list(file)).length, CALENDAR);
        await expect.poll(snapshots, { timeout: 6000 }).toBeGreaterThan(0);
        const typeAtEnd = async (text: string): Promise<void> => {
          await tour.caretAtEnd();
          await page.keyboard.type(text);
          await expect.poll(() => tour.app((app, file) => app.vault.adapter.read(file), CALENDAR), { timeout: 8000 }).toContain(text.trim());
        };
        try {
          await typeAtEnd('- [ ] Sow mint in its own pot');
          const before = await snapshots();
          // The plugin keeps a snapshot every few minutes; the tour asks for one at once.
          await tour.app((app, file) => app.internalPlugins.plugins['file-recovery'].instance.consider(app.vault.getAbstractFileByPath(file), true), CALENDAR);
          await expect.poll(snapshots, { timeout: 6000 }).toBeGreaterThan(before);
          // Enter continues the list, so only the words are typed.
          await typeAtEnd('\nOrder the pepper seeds');
          await moreOptions();
          await tour.choose('Saved snapshots...');
          const modal = page.locator('.modal.mod-file-recovery');
          const versions = modal.locator('.mod-versions .file-recovery-item');
          await versions.nth(1).waitFor({ timeout: 6000 });
          await tour.shot('42-note-tools-file-recovery');
          if (variant === 'dark') await tour.dom('note-tools-file-recovery', '.modal-container');
          await measure(tour, '42-note-tools-file-recovery');
          await tour.press(versions.last());
          await modal.locator('.file-recovery-plain, .file-recovery-text').first().waitFor({ timeout: 4000 });
          await tour.shot('42-note-tools-file-recovery-preview');
          await tour.press(modal.locator('.file-recovery-toggle .checkbox-container'));
          await modal.locator('.file-recovery-line').first().waitFor({ timeout: 4000 });
          await tour.shot('42-note-tools-file-recovery-changes');
          await measure(tour, '42-note-tools-file-recovery-changes');
          await tour.press(modal.locator('button', { hasText: 'Restore this version' }));
          await expect.poll(() => tour.app((app, file) => app.vault.adapter.read(file), CALENDAR), { timeout: 8000 }).toBe(original);
        } finally {
          await tour.calm();
          // Whatever happened above, the note is left as the vault had it.
          await tour.app(async (app, arg) => {
            const file = app.vault.getAbstractFileByPath(arg.file);
            if ((await app.vault.read(file)) !== arg.text) await app.vault.modify(file, arg.text);
          }, { file: CALENDAR, text: original });
        }

        // Daily notes: today's note, from the template. One that this step creates is removed again.
        await tour.reset();
        const now = new Date();
        const today = `Daily/${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}.md`;
        const existed = await tour.app((app, file) => !!app.vault.getAbstractFileByPath(file), today);
        try {
          await tour.ribbon("Open today's daily note");
          await expect.poll(() => tour.app((app) => app.workspace.getActiveFile()?.path ?? null), { timeout: 6000 }).toBe(today);
          await page.waitForTimeout(500);
          await tour.shot('42-note-tools-daily-note');
        } finally {
          if (!existed) {
            await tour.reset();
            await tour.app(async (app, file) => {
              const note = app.vault.getAbstractFileByPath(file);
              if (note) await app.vault.delete(note);
            }, today);
          }
        }
      });

      await tour.step('43-word-count', async () => {
        await tour.reset();
        await tour.open(NOTE, 'live');
        if (tour.phone) {
          // No status bar on a touch screen: the count is the last line of the note's menu.
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await tour.press(page.locator('.workspace-leaf.mod-active .view-actions .view-action[aria-label="More options"]'));
          await page.waitForSelector('.menu .menu-item', { timeout: 4000 });
          await page.locator('.menu .menu-item').last().evaluate((el) => el.scrollIntoView({ block: 'end' }));
          await page.waitForTimeout(300);
          await tour.shot('43-word-count');
          return;
        }
        await page.locator('.status-bar .plugin-word-count').waitFor({ timeout: 4000 });
        await tour.shot('43-word-count');
        if (variant === 'dark') await tour.dom('status-bar', '.status-bar');
        await tour.app((app) => {
          const editor = app.workspace.getLeaf(false).view.editor;
          const line = editor.getValue().split('\n').findIndex((text: string) => text.startsWith('Plain text with'));
          editor.focus();
          editor.setSelection({ line, ch: 0 }, { line, ch: 60 });
        });
        await page.waitForTimeout(400);
        await tour.shot('43-word-count-selection');
      });

      await tour.step('44-agent', async () => {
        await tour.reset();
        await tour.open(BALCONY, 'preview');
        // This server has no model: the pane opens on the screen that explains the ways to get one.
        if (tour.phone) await tour.command('hakdoc-agent:open');
        else await tour.ribbon('Open the agent');
        const agent = page.locator('.hakdoc-agent:visible').first();
        await agent.waitFor({ timeout: 6000 });
        await expect(agent).not.toHaveAttribute('data-screen', 'loading');
        if ((await agent.getAttribute('data-screen')) !== 'setup') await tour.press(agent.getByRole('button', { name: 'Back to the start' }));
        await expect(agent).toHaveAttribute('data-screen', 'setup');
        await tour.shot('44-agent-setup');
        if (variant === 'dark') await tour.dom('agent-setup', '.hakdoc-agent');
        await measure(tour, '44-agent-setup');
        for (const route of ['own', 'server']) {
          const details = agent.locator(`.hakdoc-agent-route[data-route="${route}"] details`).first();
          if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await tour.press(details.locator('summary').first());
        }
        await agent.locator('[data-field="address"]').first().waitFor({ timeout: 6000 });
        await page.waitForTimeout(300);
        await tour.pages('44-agent-setup-routes', '.hakdoc-agent:visible .hakdoc-agent-body', 6);
        await measure(tour, '44-agent-setup-routes');
        for (const route of ['own', 'server']) await tour.press(agent.locator(`.hakdoc-agent-route[data-route="${route}"] details > summary`).first());

        // Its settings tab, opened on "Connect your agents".
        await tour.reset();
        await tour.command('hakdoc-agent:connect');
        const settings = page.locator('.hakdoc-agent-settings');
        await settings.locator('[data-section="connect"] [data-field="address"]').waitFor({ timeout: 6000 });
        await page.waitForTimeout(400);
        await tour.shot('44-agent-connect');
        await measure(tour, '44-agent-connect');
        if (variant === 'dark') await tour.dom('agent-settings', '.modal.mod-settings .vertical-tab-content');
        await tour.pages('44-agent-settings', '.modal.mod-settings .vertical-tab-content-container', 6);
        await tour.calm();

        // A conversation, on the second server whose model is the stand-in.
        const server = await agentServerOnce();
        const chat = await context.newPage();
        tour.watch(chat);
        try {
          await chat.goto(`${server.base}/`);
          await chat.waitForFunction(() => (window as unknown as AppWindow).app?.workspace?.layoutReady === true && !document.querySelector('.app-splash, #hakdoc-splash'), undefined, { timeout: 30_000 });
          if (variant === 'minimal') await useMinimal(chat, fs.readFileSync(MINIMAL_CSS, 'utf8'));
          // The note the agent changes, as the vault had it before an earlier variant's conversation.
          await chat.evaluate(
            async ([file, text]) => {
              const app = (window as unknown as AppWindow).app;
              const note = app.vault.getAbstractFileByPath(file);
              if ((await app.vault.read(note)) !== text) await app.vault.modify(note, text);
              await app.workspace.openLinkText(file, '', false, { state: { mode: 'preview' } });
              app.workspace.rightSplit?.collapse?.();
              await app.commands.executeCommandById('hakdoc-agent:open');
            },
            [BALCONY, (vaultFiles as Record<string, string>)[BALCONY]] as const,
          );
          const pane = chat.locator('.hakdoc-agent:visible').first();
          await pane.waitFor({ timeout: 8000 });
          await expect(pane).not.toHaveAttribute('data-screen', 'loading');
          if ((await pane.getAttribute('data-screen')) !== 'welcome') await pane.getByRole('button', { name: 'New chat' }).click();
          await expect(pane).toHaveAttribute('data-screen', 'welcome');
          await tour.shot('44-agent-chat-start', chat);
          const task = '- [ ] Ask the neighbours about the sail';
          server.script(
            { tool: { name: 'read_note', args: { path: BALCONY } } },
            { tool: { name: 'edit_note', args: { path: BALCONY, edits: [{ old_text: task, new_text: task.replace('[ ]', '[x]') }] } } },
            { text: 'Done: the question about the sail is ticked off in [[Balcony redesign]]. The **rail** still needs measuring; shall I add a reminder to the [[Seedling calendar]]?' },
          );
          await pane.getByRole('textbox', { name: 'Message to the agent' }).fill('Tick off the question about the sail, I talked to the neighbours.');
          await pane.getByRole('button', { name: 'Send' }).click();
          const card = pane.locator('.hakdoc-agent-change').last();
          await expect(card).toContainText('Waiting for you', { timeout: 15_000 });
          await pane.locator('details.hakdoc-agent-tool summary').first().click();
          // The card's own buttons in view, under its diff.
          await card.getByRole('button', { name: 'Approve', exact: true }).scrollIntoViewIfNeeded();
          // The pointer off the transcript, so no tooltip covers it.
          const away = (): Promise<void> => (tour.phone ? Promise.resolve() : chat.mouse.move(2, 2));
          await away();
          await chat.waitForTimeout(300);
          await tour.shot('44-agent-chat-pending', chat);
          if (variant === 'dark') await tour.dom('agent-chat', '.hakdoc-agent', chat);
          await card.getByRole('button', { name: 'Approve', exact: true }).click();
          await expect(card).toContainText('Applied', { timeout: 15_000 });
          await expect(pane.locator('.hakdoc-agent-answer').last()).toContainText('shall I add a reminder', { timeout: 15_000 });
          await away();
          await chat.waitForTimeout(300);
          await tour.shot('44-agent-chat-applied', chat);
          await pane.getByRole('button', { name: 'Undo this turn’s changes' }).click();
          await expect(pane.locator('.hakdoc-agent-end-note.mod-undone')).toBeVisible({ timeout: 15_000 });
          await away();
          await tour.shot('44-agent-chat-undone', chat);
        } finally {
          await chat.close();
        }
      });

      await tour.step('45-sync', async () => {
        await tour.reset();
        const note = `Inbox/Sync check ${tour.project} ${variant}.md`;
        await tour.app(async (app, file) => {
          if (!app.vault.getAbstractFileByPath(file)) await app.vault.create(file, '# Sync check\n\nWritten on the train.\n');
        }, note);
        await tour.open(note, 'live');
        const status = tour.phone ? page.locator('.workspace-leaf.mod-active .view-action.hakdoc-sync-status') : page.locator('.status-bar-item.hakdoc-sync-status');
        const panel = page.locator('.modal.mod-sync');
        const cut = (): Promise<void> => page.route('**/api/fs/**', (route) => route.abort('internetdisconnected'));
        try {
          await expect(status).toHaveAttribute('aria-label', 'Sync status: Saved', { timeout: 10_000 });
          await tour.press(status);
          await panel.waitFor({ timeout: 4000 });
          await tour.shot('45-sync-panel');
          if (variant === 'dark') await tour.dom('sync-panel', '.modal-container');
          await measure(tour, '45-sync-panel');
          await page.keyboard.press('Escape');
          await tour.calm();

          // Offline: the edit is kept on the device and counted.
          tour.offline = true;
          await cut();
          await tour.press(page.locator('.workspace-leaf.mod-active .cm-content'));
          await page.keyboard.press('ControlOrMeta+End');
          await page.keyboard.type('\nA line written in the tunnel.');
          await expect(status).toHaveAttribute('aria-label', /Offline · 1 change waiting/, { timeout: 30_000 });
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await tour.shot('45-sync-offline');
          await tour.press(status);
          await panel.locator('.sync-panel-item[data-state="pending"]').waitFor({ timeout: 4000 });
          await tour.shot('45-sync-panel-offline');
          await measure(tour, '45-sync-panel-offline');
          await page.unroute('**/api/fs/**');
          await panel.getByRole('button', { name: 'Check connection' }).click({ timeout: 3000 }).catch(() => undefined);
          await expect(panel.locator('.sync-panel-state-label')).toHaveText('Saved', { timeout: 15_000 });
          tour.offline = false;
          await page.keyboard.press('Escape');
          await tour.calm();

          // A new version waiting: the notice, and the panel's update section. Never applied: Reload is not pressed.
          const swPath = path.join(ROOT, 'dist/web/sw.js');
          const original = fs.readFileSync(swPath, 'utf8');
          try {
            const version = await page.evaluate(async () => {
              await navigator.serviceWorker.ready;
              const controller = navigator.serviceWorker.controller;
              if (!controller) return null;
              return new Promise<string>((resolve) => {
                const channel = new MessageChannel();
                channel.port1.onmessage = (event) => resolve(event.data.version);
                controller.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
              });
            });
            if (!version) throw new Error('no service worker controls the page');
            fs.writeFileSync(swPath, original.replace(`"version":"${version}"`, `"version":"${version}-tour"`));
            await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())!.update());
            const notice = page.locator('.notice.mod-update');
            await notice.waitFor({ timeout: 15_000 });
            await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
            await tour.shot('45-sync-update-notice');
            await measure(tour, '45-sync-update-notice');
            // On the phone the notice lies over the header and its indicator: a tap on its text dismisses it first.
            if (tour.phone) {
              await notice.locator('.notice-message').tap({ position: { x: 10, y: 10 } });
              await notice.waitFor({ state: 'hidden', timeout: 4000 });
            }
            await tour.press(status);
            await panel.waitFor({ timeout: 4000 });
            await tour.shot('45-sync-panel-update');
          } finally {
            fs.writeFileSync(swPath, original);
          }
        } finally {
          tour.offline = false;
          await page.unroute('**/api/fs/**').catch(() => {});
          await tour.reset();
          await tour.app(async (app, file) => {
            const created = app.vault.getAbstractFileByPath(file);
            if (created) await app.vault.delete(created);
          }, note);
        }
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
