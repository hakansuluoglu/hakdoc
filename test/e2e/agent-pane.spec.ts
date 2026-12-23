// The agent pane in the real app. Two servers are used:
//  - the suite's own (no model configured), for the first-run screen, the settings and an outside
//    agent that connects over MCP;
//  - a second built server that this spec starts on an OS-assigned port, whose "model provider" is a
//    local stand-in speaking the Chat Completions format. No real model is ever called: the stand-in
//    is the only address the server is given, and every provider key is removed from its environment.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { spawn, type ChildProcess } from 'node:child_process';
import { cp, mkdtemp, readFile, realpath } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// ------------------------------------------------------------------------------------------------
// A scripted stand-in for an OpenAI-compatible model server
// ------------------------------------------------------------------------------------------------

type Reply =
  | { text: string; pieceDelayMs?: number }
  | { tool: { name: string; args: unknown } }
  | { status: number }
  | { hang: true };

interface StandIn {
  url: string;
  /** Parsed bodies of the requests received, oldest first. */
  requests: any[];
  /** Paths of every GET that arrived, whoever sent it (the server's lookup, or a browser). */
  gets: string[];
  script(...replies: Reply[]): void;
  close(): Promise<void>;
}

const chunk = (delta: Record<string, unknown>, finish: string | null = null): unknown => ({ id: 'chatcmpl-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] });

async function startStandIn(): Promise<StandIn> {
  const requests: any[] = [];
  const gets: string[] = [];
  const queue: Reply[] = [];
  const open = new Set<http.ServerResponse>();
  const server = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      if (req.method === 'GET') {
        gets.push(req.url ?? '');
        // The "test the connection" lookup (and anything a page might try to load from here).
        res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
        res.end(JSON.stringify({ data: [{ id: 'stand-in-model' }] }));
        return;
      }
      const body = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
      requests.push(body);
      const reply: Reply = queue.shift() ?? { text: 'Done.' };
      if ('status' in reply) {
        res.writeHead(reply.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'scripted failure', type: 'rate_limit_error' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      open.add(res);
      res.on('close', () => open.delete(res));
      const send = (data: unknown): void => void res.write(`data: ${JSON.stringify(data)}\n\n`);
      if ('hang' in reply) {
        send(chunk({ role: 'assistant', content: '' }));
        return;
      }
      void (async () => {
        if ('tool' in reply) {
          send(chunk({ tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: reply.tool.name, arguments: '' } }] }));
          send(chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(reply.tool.args) } }] }));
          send(chunk({}, 'tool_calls'));
        } else {
          send(chunk({ role: 'assistant', content: '' }));
          for (const piece of reply.text.match(/[\s\S]{1,12}/g) ?? []) {
            send(chunk({ content: piece }));
            if (reply.pieceDelayMs) await new Promise((resolve) => setTimeout(resolve, reply.pieceDelayMs));
          }
          send(chunk({}, 'stop'));
        }
        send({ id: 'chatcmpl-1', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 120, completion_tokens: 9, total_tokens: 129 } });
        res.write('data: [DONE]\n\n');
        res.end();
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    gets,
    script: (...replies) => void queue.push(...replies),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

// ------------------------------------------------------------------------------------------------
// A second HakDoc server with that stand-in as its provider
// ------------------------------------------------------------------------------------------------

interface AgentServer {
  base: string;
  vault: string;
  stop(): Promise<void>;
  /** Stop and start again on the same port, vault and data folder. */
  restart(): Promise<void>;
}

async function startAgentServer(standInUrl: string): Promise<AgentServer> {
  const vault = await realpath(await mkdtemp(path.join(tmpdir(), 'hakdoc-agent-e2e-vault-')));
  await cp(path.join(root, 'test/fixtures/vault'), vault, { recursive: true });
  const data = await realpath(await mkdtemp(path.join(tmpdir(), 'hakdoc-agent-e2e-data-')));
  let child: ChildProcess | null = null;
  let port = 0;

  const start = async (): Promise<void> => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HAKDOC_PORT: String(port),
      HAKDOC_HOST: '127.0.0.1',
      HAKDOC_VAULT: vault,
      HAKDOC_DATA_DIR: data,
      OPENAI_BASE_URL: standInUrl,
      HAKDOC_OPENAI_MODEL: 'stand-in-model',
    };
    // Whatever the machine has: this server must not be able to reach a real provider.
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'HAKDOC_AGENT_PROVIDER', 'HAKDOC_AGENT_MODEL', 'HAKDOC_AGENT_ENABLED', 'HAKDOC_MCP', 'HAKDOC_MCP_TOKEN', 'HAKDOC_MCP_WRITES']) delete env[name];
    const started = spawn(process.execPath, [path.join(root, 'dist/server/index.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    child = started;
    port = await new Promise<number>((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error(`server did not start:\n${output}`)), 20_000);
      const onData = (data: Buffer): void => {
        output += data.toString('utf8');
        const match = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output);
        if (match) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      };
      started.stdout?.on('data', onData);
      started.stderr?.on('data', onData);
      started.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`server exited with ${code}:\n${output}`));
      });
    });
  };

  const stop = async (): Promise<void> => {
    const running = child;
    child = null;
    if (!running || running.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      running.once('exit', () => resolve());
      running.kill('SIGTERM');
      setTimeout(() => running.kill('SIGKILL'), 5000).unref();
    });
  };

  await start();
  return {
    get base() {
      return `http://127.0.0.1:${port}`;
    },
    vault,
    stop,
    restart: async () => {
      await stop();
      await start();
    },
  };
}

// ------------------------------------------------------------------------------------------------
// What a user does
// ------------------------------------------------------------------------------------------------

/** Console errors, page errors and failed requests of a page, for the tests that must be clean. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.stack ?? error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') problems.push(`${message.type()}: ${message.text()}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`http ${response.status()}: ${response.request().method()} ${response.url()}`);
  });
  return problems;
}

/** `HAKDOC_E2E_THEME=light|dark` forces a theme, for looking at the screenshots in both. */
const forcedTheme = process.env.HAKDOC_E2E_THEME === 'light' || process.env.HAKDOC_E2E_THEME === 'dark' ? process.env.HAKDOC_E2E_THEME : null;

async function ready(page: Page, base: string = ''): Promise<void> {
  await page.goto(`${base}/`);
  await page.waitForFunction(() => (window as any).app?.workspace?.layoutReady === true, undefined, { timeout: 20_000 });
  if (forcedTheme) {
    await page.evaluate((theme) => {
      document.body.classList.remove('theme-dark', 'theme-light');
      document.body.classList.add(`theme-${theme}`);
    }, forcedTheme);
  }
}

const pane = (page: Page) => page.locator('.hakdoc-agent:visible').first();

async function openPane(page: Page) {
  await page.evaluate(() => (window as any).app.commands.executeCommandById('hakdoc-agent:open'));
  await expect(pane(page)).toBeVisible();
  await expect(pane(page)).not.toHaveAttribute('data-screen', 'loading');
  return pane(page);
}

async function openNote(page: Page, notePath: string): Promise<void> {
  await page.evaluate(async (target) => {
    const app = (window as any).app;
    await app.workspace.openLinkText(target, '', false, { state: { mode: 'source' } });
  }, notePath);
  await expect(page.locator('.workspace-leaf.mod-active .cm-content')).toBeVisible();
}

/** The pane on its first screen (no model), whatever an earlier test left open. */
async function firstScreen(page: Page) {
  const agent = pane(page);
  await expect(agent).toBeVisible();
  await expect(agent).not.toHaveAttribute('data-screen', 'loading');
  if ((await agent.getAttribute('data-screen')) !== 'setup') await agent.getByRole('button', { name: 'Back to the start' }).click();
  await expect(agent).toHaveAttribute('data-screen', 'setup');
  return agent;
}

/** The text of the editor that shows `notePath`, wherever the focus is. */
const editorText = (page: Page, notePath: string): Promise<string | null> =>
  page.evaluate((target) => {
    let text: string | null = null;
    (window as any).app.workspace.iterateRootLeaves((leaf: any) => {
      if (leaf.view?.file?.path === target && leaf.view.editor) text = leaf.view.editor.getValue();
    });
    return text;
  }, notePath);

/** Controls inside `root` that a finger would have trouble hitting: smaller than 44px either way. */
const tooSmall = (root: Locator): Promise<string[]> =>
  root.evaluate((el) => {
    const offenders: string[] = [];
    for (const control of Array.from(el.querySelectorAll<HTMLElement>('button, summary, select, textarea, input'))) {
      const rect = control.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.height < 43.5 || rect.width < 43.5) offenders.push(`${control.tagName} "${(control.getAttribute('aria-label') ?? control.textContent ?? '').trim().slice(0, 40)}" ${Math.round(rect.width)}x${Math.round(rect.height)}`);
    }
    return offenders;
  });

/** The pane on the start of a fresh chat, whatever an earlier test left open. */
async function newChat(page: Page) {
  const agent = await openPane(page);
  if ((await agent.getAttribute('data-screen')) !== 'welcome') await agent.getByRole('button', { name: 'New chat' }).click();
  await expect(agent).toHaveAttribute('data-screen', 'welcome');
  return agent;
}

async function send(page: Page, text: string): Promise<void> {
  const agent = pane(page);
  await agent.getByRole('textbox', { name: 'Message to the agent' }).fill(text);
  await agent.getByRole('button', { name: 'Send' }).click();
}

const fileOnServer = async (page: Page, base: string, notePath: string): Promise<string> => (await page.request.get(`${base}/api/fs/file?path=${encodeURIComponent(notePath)}`)).text();

// ================================================================================================
// No model on the server: the first screen, the settings, and an outside agent
// ================================================================================================

test.describe('without a model on the server', () => {
  test('the first screen explains the three ways to get an agent, and the app stays clean', async ({ page }, testInfo) => {
    const problems = watch(page);
    await ready(page);
    const phone = testInfo.project.name === 'phone';
    // The way in: the ribbon icon (the command on a phone, where the ribbon is in the drawer).
    if (phone) await openPane(page);
    else await page.locator('.side-dock-ribbon-action[aria-label="Open the agent"]').click();
    const agent = await firstScreen(page);
    await expect(agent.getByRole('heading', { name: 'Set up an agent for your notes' })).toBeVisible();

    const routes = agent.locator('.hakdoc-agent-route');
    await expect(routes).toHaveCount(3);
    await expect(routes.nth(0)).toContainText('Use an agent you already have');
    await expect(routes.nth(0)).toContainText('No key needed');
    await expect(routes.nth(1)).toContainText('Give this app a model of its own');
    await expect(routes.nth(1)).toContainText('API key');
    await expect(routes.nth(2)).toContainText('Install a community AI plugin');
    await expect(agent.getByRole('textbox')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('setup.png') });

    // The server's own instructions, folded away until asked for.
    await routes.nth(1).locator('summary').first().click();
    await expect(routes.nth(1)).toContainText('ANTHROPIC_API_KEY=<your key>');
    await expect(routes.nth(1)).toContainText('OPENAI_BASE_URL=http://<host>:11434/v1');
    await expect(routes.nth(1)).toContainText('docker compose up -d');
    await routes.nth(1).getByRole('button', { name: 'Check again' }).click();
    await expect(routes.nth(1)).toContainText('Still no model on the server');

    // The third route leads to the community plugin browser.
    await routes.nth(2).getByRole('button', { name: 'Browse community plugins' }).click();
    await expect(page.locator('.modal.mod-settings')).toBeVisible();
    await page.keyboard.press('Escape');
    expect(problems).toEqual([]);
  });

  test('an agent of the owner\'s own connects with the details from the pane, and its change shows up with diff and undo', async ({ page, context, baseURL }, testInfo) => {
    const problems = watch(page);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await ready(page);
    await openPane(page);
    const agent = await firstScreen(page);
    const own = agent.locator('.hakdoc-agent-route[data-route="own"]');
    await own.locator('summary').first().click();

    // The address is the one in the browser's address bar, and the token is not on screen.
    await expect(own.locator('[data-field="address"]')).toHaveText(`${baseURL}/mcp`);
    const info = await (await page.request.get('/api/agent/mcp')).json();
    expect(info.token.length).toBeGreaterThan(20);
    await expect(own).not.toContainText(info.token);
    await expect(own.locator('[data-client="claudeCode"] code')).toContainText(`claude mcp add --transport http hakdoc ${baseURL}/mcp --header "Authorization: Bearer ••••`);

    // Copy gives the working command.
    await own.getByRole('button', { name: 'Copy the Claude Code command' }).click();
    const command = await page.evaluate(() => navigator.clipboard.readText());
    expect(command).toBe(`claude mcp add --transport http hakdoc ${baseURL}/mcp --header "Authorization: Bearer ${info.token}"`);

    // Reveal shows it, hide takes it away again.
    await own.getByRole('button', { name: 'Reveal the token' }).click();
    await expect(own.locator('[data-field="token"]')).toHaveText(info.token);
    await own.getByRole('button', { name: 'Hide the token' }).click();
    await expect(own).not.toContainText(info.token);
    await page.screenshot({ path: testInfo.outputPath('connect.png') });

    // An outside agent, here the MCP SDK's own client, connects with exactly what the command carries.
    const [, address, token] = /hakdoc (\S+) --header "Authorization: Bearer ([^"]+)"/.exec(command)!;
    const client = new Client({ name: 'Claude Code', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
    await client.connect(new StreamableHTTPClientTransport(new URL(address!), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    const note = `From outside ${testInfo.project.name}.md`;
    const written = (await client.callTool({ name: 'write_note', arguments: { path: note, content: '# From outside\n\nWritten by an agent of my own.\n' } })) as { isError?: boolean };
    expect(written.isError).toBeFalsy();
    await client.close();
    expect(await fileOnServer(page, '', note)).toContain('Written by an agent of my own.');

    // The pane now offers what that agent changed.
    await page.evaluate(() => (window as any).app.internalPlugins.plugins['hakdoc-agent'].instance.store.refreshSessions());
    await own.getByRole('button', { name: 'Changes made by your agents' }).click();
    await expect(agent).toHaveAttribute('data-screen', 'session');
    await expect(agent.locator('.hakdoc-agent-turn-head.mod-external').last()).toContainText('Claude Code changed your notes');
    const card = agent.locator('.hakdoc-agent-change').filter({ hasText: note }).last();
    await expect(card).toContainText('Applied');
    await expect(card.locator('.hakdoc-agent-diff-line.mod-add').first()).toContainText('# From outside');
    await expect(agent.getByRole('textbox')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('external.png') });

    // Undo takes the note away again (to the vault's trash).
    await card.getByRole('button', { name: 'Undo this change' }).click();
    await expect(card).toContainText('Undone');
    await expect.poll(async () => (await page.request.get(`/api/fs/stat?path=${encodeURIComponent(note)}`)).json()).toEqual({ stat: null });
    expect(problems).toEqual([]);
  });

  test('the settings tab shows the connection details, the read-only state, and replaces the token', async ({ page }, testInfo) => {
    const problems = watch(page);
    await ready(page);
    await page.evaluate(() => (window as any).app.commands.executeCommandById('hakdoc-agent:connect'));
    const settings = page.locator('.hakdoc-agent-settings');
    await expect(settings).toBeVisible();
    await expect(settings.getByText('No model on the server yet.')).toBeVisible();
    const connect = settings.locator('[data-section="connect"]');
    await expect(connect.getByRole('heading', { name: 'Connect your agents' })).toBeVisible();
    await expect(connect.locator('[data-field="access"]')).toContainText('Agents can read and change notes');
    await expect(connect.locator('[data-client]')).toHaveCount(3);
    await expect(settings.locator('[data-section="privacy"]')).toContainText('Outside agents see what the MCP tools return');
    await expect(settings.locator('[data-section="external"]').getByRole('heading', { name: 'Changes made by outside agents' })).toBeVisible();
    await connect.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('settings.png') });

    // The other clients' snippets are there too, each labelled for what it is.
    await connect.locator('[data-client="claudeDesktop"] summary').click();
    await expect(connect.locator('[data-client="claudeDesktop"] code')).toContainText('"mcp-remote"');
    await expect(connect.locator('[data-client="claudeDesktop"]')).toContainText('Not tested here');

    // Replacing the token asks first, and the old token stops working at once.
    const before = (await (await page.request.get('/api/agent/mcp')).json()).token;
    await connect.getByRole('button', { name: 'Replace the token…' }).click();
    const dialog = page.locator('.modal-container.mod-confirmation');
    await expect(dialog).toContainText('Every agent set up with the current token stops working');
    await dialog.getByRole('button', { name: 'Replace token' }).click();
    await expect.poll(async () => (await (await page.request.get('/api/agent/mcp')).json()).token).not.toBe(before);
    const old = await page.request.post('/mcp', { headers: { Authorization: `Bearer ${before}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, data: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expect(old.status()).toBe(401);
    // That refused request is the point of the test; nothing else may have failed.
    expect(problems.filter((problem) => !problem.includes('/mcp'))).toEqual([]);
  });

  test('on a phone every control of the pane is at least 44px, and long text does not widen the page', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'phone', 'touch sizes are a phone matter');
    await ready(page);
    await openPane(page);
    const agent = await firstScreen(page);
    for (const summary of await agent.locator('.hakdoc-agent-route > details > summary').all()) await summary.click();
    await expect(agent.locator('[data-field="address"]')).toBeVisible();
    expect(await tooSmall(agent)).toEqual([]);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const body = agent.locator('.hakdoc-agent-body');
    expect(await body.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

    // The same in the settings: the sections that are the pane's own.
    await page.evaluate(() => (window as any).app.commands.executeCommandById('hakdoc-agent:connect'));
    const connect = page.locator('.hakdoc-agent-settings [data-section="connect"]');
    await expect(connect.locator('[data-field="address"]')).toBeVisible();
    for (const client of await connect.locator('details[data-client]').all()) {
      if (!(await client.evaluate((el) => (el as HTMLDetailsElement).open))) await client.locator('summary').click();
    }
    expect(await tooSmall(connect)).toEqual([]);
    expect(await tooSmall(page.locator('.hakdoc-agent-settings [data-section="external"]'))).toEqual([]);
  });
});

// ================================================================================================
// With a model: conversations against the local stand-in
// ================================================================================================

test.describe('with a model on the server', () => {
  let model: StandIn;
  let server: AgentServer;

  test.beforeAll(async () => {
    model = await startStandIn();
    server = await startAgentServer(model.url);
  });

  test.afterAll(async () => {
    await server?.stop();
    await model?.close();
  });

  test('a message is answered as a stream, with links that open notes, by keyboard', async ({ page }, testInfo) => {
    const problems = watch(page);
    await ready(page, server.base);
    await openNote(page, 'Welcome.md');
    const agent = await newChat(page);
    // Where the notes go is said before the first message: this model is on the owner's machine.
    await expect(agent.locator('.hakdoc-agent-welcome .hakdoc-agent-privacy')).toContainText('stay on your machines');
    await expect(agent.locator('.hakdoc-agent-composer .hakdoc-agent-chip-label').first()).toHaveText('Welcome');

    model.script({ text: 'The project hub is the [[Projects/HakDoc/Roadmap|Roadmap]], and the **syntax tour** shows callouts.', pieceDelayMs: 40 });
    const input = agent.getByRole('textbox', { name: 'Message to the agent' });
    await input.fill('What is in this vault?');
    if (testInfo.project.name === 'phone') await agent.getByRole('button', { name: 'Send' }).click();
    else await input.press('Enter');

    await expect(agent.locator('.hakdoc-agent-user-text')).toHaveText('What is in this vault?');
    // While it streams the button is "Stop"; when the turn has ended it is "Send" again.
    await expect(agent.getByRole('button', { name: 'Stop' })).toBeVisible();
    const answer = agent.locator('.hakdoc-agent-answer').last();
    await expect(answer).toContainText('shows callouts.');
    await expect(agent.getByRole('button', { name: 'Send' })).toBeVisible();
    await expect(answer.locator('strong')).toHaveText('syntax tour');
    await page.screenshot({ path: testInfo.outputPath('answer.png') });

    // The request carried the note by path and the question; no key was involved anywhere.
    const request = model.requests.at(-1);
    expect(request.model).toBe('stand-in-model');
    expect(JSON.stringify(request.messages)).toContain('active_note: Welcome.md');
    expect(JSON.stringify(request.messages)).toContain('What is in this vault?');

    // An internal link in the answer opens the note.
    await answer.locator('a.internal-link').click();
    await expect.poll(() => page.evaluate(() => (window as any).app.workspace.getActiveFile()?.path)).toBe('Projects/HakDoc/Roadmap.md');
    expect(problems).toEqual([]);
  });

  test('what was just typed in the editor is saved before the turn, and a proposed change is approved from its diff, then undone', async ({ page }, testInfo) => {
    const problems = watch(page);
    const note = `Agent edit ${testInfo.project.name}.md`;
    await ready(page, server.base);
    await page.evaluate(async (target) => {
      const app = (window as any).app;
      await app.vault.create(target, '# Plan\n\n- [ ] first item\n');
      await app.workspace.openLinkText(target, '', false, { state: { mode: 'source' } });
    }, note);
    // The note's editor, also after the pane took the focus.
    const editor = page.locator('.workspace-split.mod-root .cm-content').first();
    await expect(editor).toContainText('first item');
    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('- [ ] typed a moment ago');

    const agent = await newChat(page);
    model.script(
      { tool: { name: 'read_note', args: { path: note } } },
      { tool: { name: 'edit_note', args: { path: note, edits: [{ old_text: '- [ ] first item', new_text: '- [x] first item' }] } } },
      { text: 'Done: the first item is ticked.' },
    );
    const before = model.requests.length;
    // Sent straight after typing: the editor's own save would only come two seconds later.
    await send(page, 'Tick the first item');

    // The read step, as a compact line that expands to what was asked.
    const step = agent.locator('details.hakdoc-agent-tool').first();
    await expect(step).toContainText(`Read ${note}`);
    await step.locator('summary').click();
    await expect(step.locator('code')).toContainText(`"path": "${note}"`);

    // The change waits: a diff card, a banner, and nothing on disk yet.
    const card = agent.locator('.hakdoc-agent-change').last();
    await expect(card).toContainText('Waiting for you');
    await expect(card.locator('.hakdoc-agent-diff-line.mod-del')).toContainText('- [ ] first item');
    await expect(card.locator('.hakdoc-agent-diff-line.mod-add')).toContainText('- [x] first item');
    await expect(agent.locator('.hakdoc-agent-banner.mod-pending')).toContainText('A change is waiting for your approval.');
    await page.screenshot({ path: testInfo.outputPath('pending.png') });
    // The model read the text that was in the editor, not an older copy from disk.
    expect(JSON.stringify(model.requests[before + 1].messages)).toContain('typed a moment ago');
    expect(await fileOnServer(page, server.base, note)).toContain('- [ ] first item');

    await card.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(card).toContainText('Applied');
    await expect(agent.locator('.hakdoc-agent-answer').last()).toContainText('Done: the first item is ticked.');
    await expect.poll(() => fileOnServer(page, server.base, note)).toContain('- [x] first item');
    // The open editor follows the agent's write, and keeps what the user typed.
    await expect.poll(() => editorText(page, note)).toContain('- [x] first item');
    expect(await editorText(page, note)).toContain('typed a moment ago');
    await page.screenshot({ path: testInfo.outputPath('applied.png') });

    // Undo the whole turn.
    await agent.getByRole('button', { name: 'Undo this turn’s changes' }).click();
    await expect(agent.locator('.hakdoc-agent-end-note.mod-undone')).toHaveText('The changes of this turn were undone.');
    await expect.poll(() => fileOnServer(page, server.base, note)).toContain('- [ ] first item');
    await expect(card).toContainText('Undone');
    expect(problems).toEqual([]);
  });

  test('a change can be rejected with a note, and auto mode applies without asking and undoes per change', async ({ page }, testInfo) => {
    const note = `Agent modes ${testInfo.project.name}.md`;
    await ready(page, server.base);
    await page.evaluate((target) => (window as any).app.vault.create(target, 'alpha\n'), note);
    await openNote(page, note);
    const agent = await newChat(page);

    model.script({ tool: { name: 'append_to_note', args: { path: note, content: 'beta' } } }, { text: 'Understood, I left it alone.' });
    await send(page, 'Add beta');
    const first = agent.locator('.hakdoc-agent-change').last();
    await expect(first).toContainText('Waiting for you');
    await first.getByRole('button', { name: 'Reject' }).click();
    const dialog = page.locator('.modal.hakdoc-agent-prompt');
    await dialog.getByRole('textbox').fill('not in this note');
    await dialog.getByRole('button', { name: 'Reject' }).click();
    await expect(first).toContainText('Not applied');
    await expect(first).toContainText('Your note: not in this note');
    await expect(agent.locator('.hakdoc-agent-answer').last()).toContainText('I left it alone.');
    // The model was told, in the tool result, what the user said.
    expect(JSON.stringify(model.requests.at(-1).messages)).toContain('not in this note');
    expect(await fileOnServer(page, server.base, note)).toBe('alpha\n');

    // Auto: said plainly what it means, then the write happens without a question.
    await agent.getByRole('radio', { name: 'Auto' }).click();
    await expect(agent.locator('.hakdoc-agent-mode-desc')).toContainText('changes are written at once, without asking');
    model.script({ tool: { name: 'append_to_note', args: { path: note, content: 'gamma' } } }, { text: 'Added.' });
    await send(page, 'Add gamma');
    const second = agent.locator('.hakdoc-agent-change').last();
    await expect(second).toContainText('Applied');
    await expect(agent.locator('.hakdoc-agent-answer').last()).toContainText('Added.');
    await expect.poll(() => fileOnServer(page, server.base, note)).toBe('alpha\ngamma\n');
    await second.getByRole('button', { name: 'Undo this change' }).click();
    await expect(second).toContainText('Undone');
    await expect.poll(() => fileOnServer(page, server.base, note)).toBe('alpha\n');
    await page.screenshot({ path: testInfo.outputPath('modes.png') });
  });

  test('a running turn can be stopped, a rate limit is explained and retried, and notes are mentioned with [[', async ({ page }, testInfo) => {
    await ready(page, server.base);
    await openNote(page, 'Welcome.md');
    const agent = await newChat(page);

    // Stop.
    model.script({ hang: true });
    await send(page, 'Take your time');
    await agent.getByRole('button', { name: 'Stop' }).click();
    await expect(agent.locator('.hakdoc-agent-end-note').last()).toHaveText('Stopped.');

    // The provider limits requests: said in words, with a way to try again.
    model.script({ status: 429 }, { text: 'Second time lucky.' });
    await send(page, 'Try this');
    await expect(agent.locator('.hakdoc-agent-end-note').last()).toContainText('limiting requests right now');
    await page.screenshot({ path: testInfo.outputPath('rate-limited.png') });
    await agent.getByRole('button', { name: 'Try again' }).click();
    await expect(agent.locator('.hakdoc-agent-answer').last()).toContainText('Second time lucky.');

    // `[[` opens the note picker; the chosen note goes along as a mention.
    const input = agent.getByRole('textbox', { name: 'Message to the agent' });
    await input.click();
    await input.pressSequentially('Compare with [[');
    const picker = page.locator('.prompt');
    await expect(picker).toBeVisible();
    await picker.locator('input').fill('Glossary');
    await picker.locator('.suggestion-item').first().click();
    await expect(input).toHaveValue('Compare with [[Glossary]]');
    await expect(agent.locator('.hakdoc-agent-composer .hakdoc-agent-chip-label')).toHaveText(['Welcome', 'Glossary']);
    model.script({ text: 'Compared.' });
    await agent.getByRole('button', { name: 'Send' }).click();
    await expect(agent.locator('.hakdoc-agent-answer').last()).toContainText('Compared.');
    const sent = JSON.stringify(model.requests.at(-1).messages);
    expect(sent).toContain('mentioned_notes: Reference/Glossary.md');
    // A mentioned note travels with its text.
    expect(sent).toContain(((await readFile(path.join(server.vault, 'Reference/Glossary.md'), 'utf8')).split('\n').find((line) => line.trim().length > 12) ?? '').trim().slice(0, 12));
  });

  test('a chat started on one device is followed live on another', async ({ page, browser }, testInfo) => {
    await ready(page, server.base);
    const agent = await newChat(page);
    model.script({ hang: true });
    await send(page, `Shared between devices ${testInfo.project.name}`);
    await expect(agent.getByRole('button', { name: 'Stop' })).toBeVisible();

    // A second device opens the app while the turn runs: it lands in the same chat, mid-turn.
    const other = await browser.newContext({ ...testInfo.project.use });
    const second = await other.newPage();
    await ready(second, server.base);
    const mirror = await openPane(second);
    await expect(mirror.locator('.hakdoc-agent-user-text').last()).toHaveText(`Shared between devices ${testInfo.project.name}`);
    await expect(mirror.getByRole('button', { name: 'Stop' })).toBeVisible();

    // It can even stop the turn; the first device sees that at once.
    await mirror.getByRole('button', { name: 'Stop' }).click();
    await expect(agent.locator('.hakdoc-agent-end-note').last()).toHaveText('Stopped.');

    // And the next turn, sent from the first device, streams on the second.
    model.script({ text: 'Seen on both devices.', pieceDelayMs: 30 });
    await send(page, 'Once more');
    await expect(mirror.locator('.hakdoc-agent-answer').last()).toContainText('Seen on both devices.');
    await expect(agent.locator('.hakdoc-agent-answer').last()).toContainText('Seen on both devices.');
    await other.close();
  });

  test('going offline is shown, and the stream resumes afterwards without losing or repeating anything', async ({ page, context }, testInfo) => {
    await ready(page, server.base);
    const agent = await newChat(page);
    model.script({ text: 'Before the tunnel.' });
    await send(page, 'One');
    await expect(agent.locator('.hakdoc-agent-answer').last()).toContainText('Before the tunnel.');

    await context.setOffline(true);
    await expect(agent.locator('.hakdoc-agent-banner.mod-offline')).toContainText('You are offline.');
    await expect(agent.getByRole('textbox', { name: 'Message to the agent' })).toBeEditable();
    await agent.getByRole('textbox', { name: 'Message to the agent' }).fill('Two');
    await expect(agent.getByRole('button', { name: 'Send' })).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath('offline.png') });

    await context.setOffline(false);
    await expect(agent.locator('.hakdoc-agent-banner.mod-offline')).toHaveCount(0);
    model.script({ text: 'After the tunnel.' });
    await agent.getByRole('button', { name: 'Send' }).click();
    await expect(agent.locator('.hakdoc-agent-answer').last()).toContainText('After the tunnel.');
    await expect(agent.locator('.hakdoc-agent-user-text')).toHaveText(['One', 'Two']);
    await expect(agent.locator('.hakdoc-agent-answer')).toHaveCount(2);
  });

  test('a turn interrupted by a server restart is reported, and can be tried again', async ({ page }) => {
    await ready(page, server.base);
    const agent = await newChat(page);
    model.script({ hang: true });
    await send(page, 'Interrupted by a restart');
    await expect(agent.getByRole('button', { name: 'Stop' })).toBeVisible();

    await server.restart();
    // The stream finds the server again by itself and learns how the turn ended.
    await expect(agent.locator('.hakdoc-agent-end-note').last()).toContainText('The server restarted while this turn was running.', { timeout: 30_000 });
    await expect(agent.locator('.hakdoc-agent-banner.mod-offline')).toHaveCount(0);
    model.script({ text: 'Back again.' });
    await agent.getByRole('button', { name: 'Try again' }).click();
    await expect(agent.locator('.hakdoc-agent-answer').last()).toContainText('Back again.');
  });

  test('a quick action on the selection shows a diff and replaces nothing until it is accepted', async ({ page }, testInfo) => {
    const note = `Quick ${testInfo.project.name}.md`;
    await ready(page, server.base);
    await page.evaluate((target) => (window as any).app.vault.create(target, 'Keep this line.\nThis sentence is far too long and winding.\nAnd this one.\n'), note);
    await openNote(page, note);
    await expect(page.locator('.workspace-leaf.mod-active .cm-content')).toContainText('far too long');
    // Select the middle line, then ask for a rewrite from the editor (the menu entry runs the same command).
    await page.evaluate(() => {
      const editor = (window as any).app.workspace.activeEditor.editor;
      editor.setSelection({ line: 1, ch: 0 }, { line: 1, ch: editor.getLine(1).length });
    });
    model.script({ text: 'This sentence is short.' });
    await page.evaluate(() => (window as any).app.commands.executeCommandById('hakdoc-agent:rewrite-selection'));
    const dialog = page.locator('.modal.hakdoc-agent-quick');
    await dialog.getByRole('textbox').fill('shorter');
    await dialog.getByRole('button', { name: 'Rewrite' }).click();
    await expect(dialog.locator('.hakdoc-agent-diff-line.mod-del')).toContainText('far too long and winding');
    await expect(dialog.locator('.hakdoc-agent-diff-line.mod-add')).toContainText('This sentence is short.');
    await page.screenshot({ path: testInfo.outputPath('quick.png') });
    // Nothing has been replaced yet.
    expect(await page.evaluate(() => (window as any).app.workspace.activeEditor.editor.getValue())).toContain('far too long and winding');
    // The quick request carries no tools: it cannot write anything by itself.
    expect(model.requests.at(-1).tools).toBeUndefined();

    await dialog.getByRole('button', { name: 'Replace the selection' }).click();
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).app.workspace.activeEditor.editor.getValue())).toBe('Keep this line.\nThis sentence is short.\nAnd this one.\n');
    await expect.poll(() => fileOnServer(page, server.base, note), { timeout: 10_000 }).toContain('This sentence is short.');
  });

  test('the editor menu offers the quick actions, and the pane also opens as a tab', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'phone', 'the context menu and tabs are pointer features');
    await ready(page, server.base);
    await openNote(page, 'Welcome.md');
    const editor = page.locator('.workspace-leaf.mod-active .cm-content');
    await editor.locator('.cm-line', { hasText: 'This vault is the fixture' }).dblclick();
    await editor.locator('.cm-line', { hasText: 'This vault is the fixture' }).click({ button: 'right' });
    const menu = page.locator('.menu');
    await expect(menu.getByText('Agent: rewrite…')).toBeVisible();
    await expect(menu.getByText('Agent: summarise')).toBeVisible();
    await expect(menu.getByText('Agent: continue writing')).toBeVisible();
    await expect(menu.getByText('Ask the agent about this')).toBeVisible();
    await page.keyboard.press('Escape');

    await page.evaluate(() => (window as any).app.commands.executeCommandById('hakdoc-agent:open-tab'));
    await expect(page.locator('.workspace-split.mod-root .hakdoc-agent')).toBeVisible();
    await expect(page.locator('.workspace-split.mod-root .workspace-tab-header.is-active')).toContainText('Agent');
    await page.screenshot({ path: testInfo.outputPath('tab.png') });
    // Back to the sidebar, from the view's own menu.
    await page.locator('.workspace-split.mod-root .workspace-leaf.mod-active .view-actions .clickable-icon').last().click();
    await page.locator('.menu').getByText('Move to the sidebar').click();
    await expect(page.locator('.workspace-split.mod-root .hakdoc-agent')).toHaveCount(0);
    await expect(pane(page)).toBeVisible();
  });

  test('an answer cannot make the browser fetch from another site or draw a diagram by itself', async ({ page }) => {
    await ready(page, server.base);
    const agent = await newChat(page);
    // The address is the stand-in's own, so a request for it would be seen here.
    const origin = new URL(model.url).origin;
    const before = model.gets.length;
    model.script({
      text: `Here is a chart: ![chart](${origin}/pixel.png?note=secret) and <img src="${origin}/tag.png">.\n\n\`\`\`mermaid\ngraph TD; A-->B\n\`\`\`\n\nThe welcome note is [[Welcome]].`,
    });
    await send(page, 'Show me a chart');
    const answer = agent.locator('.hakdoc-agent-answer').last();
    await expect(answer).toContainText('The welcome note is');
    // What was an image is a link to follow or not; the tag and the diagram are shown as text.
    await expect(answer.locator('img')).toHaveCount(0);
    await expect(answer.locator('a', { hasText: 'chart' })).toHaveAttribute('href', `${origin}/pixel.png?note=secret`);
    await expect(answer).toContainText(`<img src="${origin}/tag.png">`);
    await expect(answer.locator('.mermaid')).toHaveCount(0);
    await expect(answer.locator('pre code')).toContainText('graph TD; A-->B');
    await expect(answer.locator('a.internal-link')).toHaveText('Welcome');
    // Give a stray request time to arrive, then see that none did.
    await page.waitForTimeout(500);
    expect(model.gets.slice(before)).toEqual([]);
  });

  test('a note in a folder the owner excluded is not sent along, and the message still goes through', async ({ page }) => {
    await ready(page, server.base);
    const setExcluded = (folders: string[]): Promise<void> =>
      page.evaluate(async (excludedFolders) => {
        const plugin = (window as any).app.internalPlugins.plugins['hakdoc-agent'].instance;
        plugin.agentSettings = await plugin.store.api.updateSettings({ excludedFolders });
        plugin.store.notify();
      }, folders);
    await setExcluded(['Daily']);
    try {
      await openNote(page, 'Daily/2026-12-23.md');
      await page.evaluate(() => {
        const editor = (window as any).app.workspace.activeEditor.editor;
        editor.setSelection({ line: 0, ch: 0 }, { line: 0, ch: editor.getLine(0).length });
      });
      const agent = await newChat(page);
      const chip = agent.locator('.hakdoc-agent-composer .hakdoc-agent-chip.mod-excluded');
      await expect(chip).toContainText('2026-12-23');
      await expect(agent.locator('.hakdoc-agent-composer .hakdoc-agent-chip')).toHaveCount(1);
      model.script({ text: 'Answered without the note.' });
      await send(page, 'A general question');
      await expect(agent.locator('.hakdoc-agent-answer').last()).toContainText('Answered without the note.');
      await expect(agent.locator('.hakdoc-agent-composer-error')).toBeHidden();
      const sent = JSON.stringify(model.requests.at(-1).messages);
      expect(sent).not.toContain('Daily/2026-12-23.md');
      expect(sent).toContain('A general question');
    } finally {
      await setExcluded([]);
    }
  });

  test('on a phone the controls of a conversation, the chat list and the dialogs are at least 44px', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'phone', 'touch sizes are a phone matter');
    const note = 'Sizes phone.md';
    await ready(page, server.base);
    await page.evaluate((target) => (window as any).app.vault.create(target, 'one line to rewrite\n'), note);
    await openNote(page, note);
    await page.evaluate(() => {
      const editor = (window as any).app.workspace.activeEditor.editor;
      editor.setSelection({ line: 0, ch: 0 }, { line: 0, ch: editor.getLine(0).length });
    });
    const agent = await newChat(page);
    model.script({ tool: { name: 'read_note', args: { path: note } } }, { tool: { name: 'append_to_note', args: { path: note, content: 'more' } } }, { text: 'Left as it was.' });
    await send(page, 'Add a line');
    const card = agent.locator('.hakdoc-agent-change').last();
    await expect(card).toContainText('Waiting for you');
    await agent.locator('details.hakdoc-agent-tool summary').first().click();
    // A running turn with an open step, a waiting card, its banner and the message box.
    expect(await tooSmall(agent)).toEqual([]);

    // The dialog that asks why a change is rejected.
    await card.getByRole('button', { name: 'Reject' }).click();
    const prompt = page.locator('.modal.hakdoc-agent-prompt .modal-content');
    await expect(prompt).toBeVisible();
    expect(await tooSmall(prompt)).toEqual([]);
    await prompt.getByRole('button', { name: 'Reject' }).click();
    await expect(agent.locator('.hakdoc-agent-answer').last()).toContainText('Left as it was.');
    // The finished turn: its footer and the card that was not applied.
    expect(await tooSmall(agent)).toEqual([]);

    // The list of chats.
    await agent.getByRole('button', { name: 'Chats' }).click();
    await expect(agent).toHaveAttribute('data-screen', 'list');
    expect(await tooSmall(agent)).toEqual([]);
    await agent.getByRole('button', { name: 'Back to the conversation' }).click();

    // The quick-action dialog, before and after the model answered. Back in the note first: the
    // quick actions are editor commands.
    await openNote(page, note);
    await page.evaluate(() => {
      const editor = (window as any).app.workspace.activeEditor.editor;
      editor.setSelection({ line: 0, ch: 0 }, { line: 0, ch: editor.getLine(0).length });
    });
    model.script({ text: 'one shorter line' });
    await page.evaluate(() => (window as any).app.commands.executeCommandById('hakdoc-agent:rewrite-selection'));
    const quick = page.locator('.modal.hakdoc-agent-quick .modal-content');
    await expect(quick.getByRole('textbox')).toBeVisible();
    expect(await tooSmall(quick)).toEqual([]);
    await quick.getByRole('textbox').fill('shorter');
    await quick.getByRole('button', { name: 'Rewrite' }).click();
    await expect(quick.locator('.hakdoc-agent-diff-line.mod-add')).toContainText('one shorter line');
    expect(await tooSmall(quick)).toEqual([]);
    await quick.getByRole('button', { name: 'Discard' }).click();
  });

  test('on a phone the pane becomes the whole screen from its own menu, with the message box clear of the navigation bar', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'phone', 'the whole-screen layout is the phone one');
    await ready(page, server.base);
    const agent = await newChat(page);
    await agent.getByRole('button', { name: 'More' }).click();
    await page.locator('.menu').getByText('Open as a tab (full screen on a phone)').click();
    const full = page.locator('.workspace-split.mod-root .hakdoc-agent');
    await expect(full).toBeVisible();
    await expect(full).toHaveAttribute('data-screen', 'welcome');
    const viewport = page.viewportSize()!;
    expect(Math.round(await full.evaluate((el) => el.getBoundingClientRect().width))).toBe(viewport.width);

    // Nothing lies over the controls: what is at the centre of the send button is the send button.
    model.script({ text: 'Full screen answer.' });
    await full.getByRole('textbox', { name: 'Message to the agent' }).fill('Hello from the whole screen');
    // (Polled: the drawer the pane came from is still sliding away for a moment.)
    const covered = (): Promise<{ send: boolean; list: boolean; input: boolean }> =>
      full.evaluate((el) => {
        const hit = (selector: string): boolean => {
          const control = el.querySelector(selector) as HTMLElement;
          const rect = control.getBoundingClientRect();
          const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return !!top && (top === control || control.contains(top));
        };
        return { send: hit('.hakdoc-agent-send'), list: hit('.hakdoc-agent-bar-list'), input: hit('.hakdoc-agent-input') };
      });
    await expect.poll(covered).toEqual({ send: true, list: true, input: true });
    await full.getByRole('button', { name: 'Send' }).click();
    await expect(full.locator('.hakdoc-agent-answer').last()).toContainText('Full screen answer.');
    await page.screenshot({ path: testInfo.outputPath('phone-full-screen.png') });

    // And back into the drawer, with the same conversation.
    await full.getByRole('button', { name: 'More' }).click();
    await page.locator('.menu').getByText('Move to the sidebar').click();
    await expect(page.locator('.workspace-split.mod-root .hakdoc-agent')).toHaveCount(0);
    await expect(pane(page).locator('.hakdoc-agent-answer').last()).toContainText('Full screen answer.');
  });

  test('the settings name the provider, test the connection, and say where notes go', async ({ page }) => {
    await ready(page, server.base);
    await page.evaluate(() => (window as any).app.commands.executeCommandById('hakdoc-agent:connect'));
    const settings = page.locator('.hakdoc-agent-settings');
    await expect(settings.getByText('Ready. The server has a model configured.')).toBeVisible();
    const provider = settings.locator('.setting-item', { hasText: 'Provider' }).first();
    await expect(provider).toContainText('OpenAI-compatible');
    await expect(settings.locator('[data-section="privacy"]')).toContainText('stays on your own machines');
    await settings.getByRole('button', { name: 'Test', exact: true }).click();
    await expect(settings.getByText('It works: the provider accepts the key and knows the model.')).toBeVisible();
    // Limits the server exposes are shown with their values.
    await expect(settings.getByRole('textbox', { name: 'Steps per turn' })).toHaveValue('30');
  });
});
