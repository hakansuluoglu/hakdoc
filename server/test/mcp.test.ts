// The MCP endpoint, driven by the MCP SDK's own client over real HTTP. No other MCP client
// (Claude Code, Claude Desktop) has been run against it.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, McpInfo } from '../../shared/agent/protocol.ts';
import { SecretValue } from '../agent/config.ts';
import { EXTERNAL_LIMITS } from '../agent/external.ts';
import type { McpOptions } from '../mcp/index.ts';
import type { VaultChange } from '../vault/watcher.ts';
import { startAgentServer, type AgentTestServer } from './agent-helpers.ts';

const servers: AgentTestServer[] = [];
const clients: Client[] = [];

/** A server with no model key at all: the MCP endpoint must not need one. */
async function start(mcp: Partial<McpOptions> = {}, extra: Parameters<typeof startAgentServer>[0] = {}): Promise<AgentTestServer> {
  const t = await startAgentServer({ key: false, ...extra, server: { mcp: { enabled: true, writes: true, ...mcp }, ...extra.server } });
  servers.push(t);
  return t;
}

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => undefined);
  for (const t of servers.splice(0)) await t.stop();
  vi.restoreAllMocks();
});

const info = async (t: AgentTestServer): Promise<McpInfo> => (await t.agent('GET', '/mcp')).json();

type Era = 'legacy' | 'modern';

/** Connect the SDK's client. `legacy` is the 2025 handshake (what most clients speak today), `modern` the 2026-07-28 one. */
async function connect(t: AgentTestServer, era: Era = 'modern', token?: string, name = 'test-agent'): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' }, era === 'modern' ? { versionNegotiation: { mode: 'auto' } } : {});
  const bearer = token ?? (await info(t)).token;
  await client.connect(new StreamableHTTPClientTransport(new URL(`${t.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${bearer}` } } }));
  clients.push(client);
  return client;
}

interface Called {
  text: string;
  isError: boolean;
  json: any;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<Called> {
  const result = (await client.callTool({ name, arguments: args })) as { content: Array<{ type: string; text: string }>; isError?: boolean };
  const text = result.content.map((block) => block.text).join('');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { text, isError: result.isError === true, json };
}

/** A raw JSON-RPC request, for what the SDK client would hide (status codes, headers). */
function post(t: AgentTestServer, headers: Record<string, string>, body: unknown = { jsonrpc: '2.0', id: 1, method: 'tools/list' }): Promise<Response> {
  return fetch(`${t.base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  });
}

const sessionsOf = async (t: AgentTestServer): Promise<Array<{ id: string; kind?: string; client?: string; title: string }>> =>
  (await (await t.agent('GET', '/sessions')).json()).sessions;

describe('connecting', () => {
  it('tells the owner the address and the token, only through the guarded API', async () => {
    const t = await start();
    const response = await t.agent('GET', '/mcp');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body: McpInfo = await response.json();
    expect(body).toMatchObject({ enabled: true, url: `${t.base}/mcp`, path: '/mcp', writes: true, tokenSource: 'file' });
    expect(body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Minted once, kept outside the vault, readable by the owner only.
    const file = path.join(t.dataDir, 'mcp-token');
    expect((await fs.readFile(file, 'utf8')).trim()).toBe(body.token);
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    expect((await info(t)).token).toBe(body.token);

    // The address is the one the owner's browser used, as the reverse proxy reports it.
    const proxied = await fetch(`${t.base}/api/agent/mcp`, { headers: { 'x-forwarded-host': 'pi.tail1234.ts.net:8443', 'x-forwarded-proto': 'https' } });
    expect(((await proxied.json()) as McpInfo).url).toBe('https://pi.tail1234.ts.net:8443/mcp');

    expect((await fetch(`${t.base}/api/agent/mcp`, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await fetch(`${t.base}/api/agent/mcp/token`, { method: 'POST' })).status).toBe(403);
  });

  for (const era of ['legacy', 'modern'] as const) {
    it(`a ${era} client connects, sees the tools and the instructions`, async () => {
      const t = await start();
      const client = await connect(t, era);
      expect(client.getProtocolEra()).toBe(era);
      expect(client.getServerVersion()).toMatchObject({ name: 'hakdoc', version: 'test' });
      // No list-changed notifications: nothing invites a client to hold a stream open.
      expect(client.getServerCapabilities()).toEqual({ tools: { listChanged: false } });
      expect(client.getInstructions()).toContain('relative to the vault root');
      expect(client.getInstructions()).toContain('[[Note name]]');

      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual([
        'list_files',
        'read_note',
        'search_vault',
        'get_note_info',
        'write_note',
        'edit_note',
        'append_to_note',
        'append_to_daily_note',
        'move_path',
      ]);
      expect(tools.some((tool) => /delete|remove|shell|bash|exec|fetch|http/i.test(tool.name))).toBe(false);
      for (const tool of tools) {
        expect(tool.description, tool.name).toMatch(/vault/);
        expect(tool.inputSchema.type).toBe('object');
        expect(tool.annotations?.openWorldHint).toBe(false);
      }
      const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
      expect(byName.read_note!.annotations).toMatchObject({ readOnlyHint: true });
      expect(byName.edit_note!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
      expect(byName.append_to_note!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
      // There is no user clock on this path, so the daily note needs its date.
      expect(byName.append_to_daily_note!.inputSchema.required).toEqual(['content', 'date']);
      expect(byName.read_note!.inputSchema.required).toEqual(['path']);
    });
  }

  it('refuses a missing, wrong or misplaced token with the bearer challenge', async () => {
    const t = await start();
    const { token } = await info(t);

    const missing = await post(t, {});
    expect(missing.status).toBe(401);
    expect(missing.headers.get('www-authenticate')).toBe('Bearer realm="hakdoc-mcp"');
    expect(await missing.json()).toMatchObject({ jsonrpc: '2.0', error: { message: 'a bearer token is required' }, id: null });

    for (const wrong of [`${token}x`, token.slice(0, -1), 'x', token.toUpperCase()]) {
      const response = await post(t, { authorization: `Bearer ${wrong}` });
      expect(response.status, wrong.length.toString()).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe('Bearer realm="hakdoc-mcp", error="invalid_token"');
    }
    expect((await post(t, { authorization: `Basic ${token}` })).status).toBe(401);
    // A token in the URL is not a token.
    const inUrl = await fetch(`${t.base}/mcp?token=${token}&access_token=${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(inUrl.status).toBe(401);
    expect((await fetch(`${t.base}/mcp`)).status).toBe(401);

    await expect(connect(t, 'legacy', 'not-the-token')).rejects.toThrow();
    await expect(connect(t, 'modern', 'not-the-token')).rejects.toThrow();
    expect((await post(t, { authorization: `Bearer ${token}` })).status).toBe(200);
  });

  it('refuses a browser on another site, and a host name it is not meant to be reached by, even with the right token', async () => {
    const t = await start();
    const authorization = `Bearer ${(await info(t)).token}`;
    const refusedHeaders: Array<Record<string, string>> = [
      { origin: 'https://evil.example.com' },
      { origin: 'null' },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site', origin: `http://127.0.0.1:1` },
      { 'x-forwarded-host': 'evil.example.com' },
    ];
    for (const headers of refusedHeaders) {
      const response = await post(t, { authorization, ...headers });
      expect(response.status, JSON.stringify(headers)).toBe(403);
    }
    // The page's own origin and a client that is not a browser pass.
    expect((await post(t, { authorization, origin: t.base })).status).toBe(200);
    expect((await post(t, { authorization })).status).toBe(200);
  });

  it('is absent when switched off', async () => {
    const t = await start({ enabled: false });
    expect(await info(t)).toMatchObject({ enabled: false, token: '', writes: true });
    const response = await post(t, { authorization: 'Bearer anything' });
    expect(response.status).toBe(404);
    expect(await fs.readdir(t.dataDir)).not.toContain('mcp-token');
    expect((await t.agent('POST', '/mcp/token')).status).toBe(400);
    await expect(connect(t, 'legacy', 'anything')).rejects.toThrow();
  });

  it('rotates the token: the old one stops working at once', async () => {
    const t = await start();
    const before = (await info(t)).token;
    const client = await connect(t, 'legacy', before);
    expect((await client.listTools()).tools).toHaveLength(9);

    const rotated = await t.agent('POST', '/mcp/token');
    expect(rotated.headers.get('cache-control')).toBe('no-store');
    const after = ((await rotated.json()) as McpInfo).token;
    expect(after).not.toBe(before);
    expect(after).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await info(t)).token).toBe(after);

    await expect(client.listTools()).rejects.toThrow();
    expect((await post(t, { authorization: `Bearer ${before}` })).status).toBe(401);
    expect((await (await connect(t, 'legacy', after)).listTools()).tools).toHaveLength(9);
    // It survives a restart.
    const { dataDir, vaultDir } = t;
    await t.shutdown();
    servers.splice(servers.indexOf(t), 1);
    const restarted = await start({}, { dataDir, server: { vaultDir } });
    expect((await info(restarted)).token).toBe(after);
  });

  it('takes a fixed token from the environment and does not rotate it', async () => {
    const fixed = 'fixed-token-from-the-environment-0123456789';
    const t = await start({ token: new SecretValue(fixed) });
    expect(await info(t)).toMatchObject({ token: fixed, tokenSource: 'env' });
    expect((await (await connect(t, 'legacy', fixed)).listTools()).tools).toHaveLength(9);
    const refused = await t.agent('POST', '/mcp/token');
    expect(refused.status).toBe(400);
    expect((await refused.json()).error.message).toContain('HAKDOC_MCP_TOKEN');
    expect(await fs.readdir(t.dataDir)).not.toContain('mcp-token');

    // A token short enough to guess, or one that could not travel in a header or a command line, is not used.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const unusable of ['short', 'a token with spaces in it, long enough', 'quote"and$dollar-long-enough-0123456789']) {
      const weak = await start({ token: new SecretValue(unusable) });
      expect(await info(weak)).toMatchObject({ tokenSource: 'file' });
      expect((await info(weak)).token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    }
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/spaces in it|dollar/);
  });

  it('is not shadowed by the web client, and answers OAuth discovery probes plainly', async () => {
    const webDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-web-')));
    await fs.writeFile(path.join(webDir, 'index.html'), '<!doctype html><title>HakDoc</title>');
    const t = await start({}, { server: { webDir } });
    try {
      expect(await (await fetch(`${t.base}/some/page`)).text()).toContain('<title>HakDoc</title>');
      const get = await fetch(`${t.base}/mcp`);
      expect(get.status).toBe(401);
      expect(get.headers.get('content-type')).toContain('application/json');
      for (const probe of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server', '/.well-known/openid-configuration']) {
        const response = await fetch(`${t.base}${probe}`);
        expect(response.status, probe).toBe(404);
        expect(response.headers.get('content-type'), probe).toContain('application/json');
      }
      expect((await (await connect(t, 'modern')).listTools()).tools).toHaveLength(9);
    } finally {
      await fs.rm(webDir, { recursive: true, force: true });
    }
  });
});

describe('tools', () => {
  async function vault(t: AgentTestServer): Promise<void> {
    await t.write('Notes/Alpha.md', '---\naliases: [First]\ntags: [topic]\n---\n# Alpha\n\nSee [[Beta]].\nneedle here\n');
    await t.write('Notes/Beta.md', '# Beta\n\nBack to [[Alpha]] #project\n');
    await t.write('Private/Diary.md', 'diary-secret-text needle [[Alpha]]\n');
    await t.write('.obsidian/app.json', '{"note":"config-secret-text needle"}');
    await t.agent('PUT', '/settings', { excludedFolders: ['Private'] });
  }

  for (const era of ['legacy', 'modern'] as const) {
    it(`every tool works for a ${era} client`, async () => {
      const t = await start();
      await vault(t);
      const client = await connect(t, era);

      const listed = await call(client, 'list_files', { recursive: true });
      expect(listed.json.entries.map((entry: { path: string }) => entry.path)).toEqual(['Notes', 'Notes/Alpha.md', 'Notes/Beta.md']);

      const read = await call(client, 'read_note', { path: 'Notes/Beta.md' });
      expect(read.json).toMatchObject({ path: 'Notes/Beta.md', total_lines: 3, truncated: false, content: '# Beta\n\nBack to [[Alpha]] #project\n' });

      expect((await call(client, 'search_vault', { query: 'needle' })).json.results).toEqual([{ path: 'Notes/Alpha.md', name_match: false, matches: [{ line: 8, text: 'needle here' }] }]);
      expect((await call(client, 'search_vault', { query: 'first', scope: 'path' })).json.results.map((hit: { path: string }) => hit.path)).toEqual(['Notes/Alpha.md']);
      expect((await call(client, 'search_vault', { query: '#project', scope: 'tag' })).json.results.map((hit: { path: string }) => hit.path)).toEqual(['Notes/Beta.md']);

      const about = await call(client, 'get_note_info', { path: 'Notes/Alpha.md' });
      expect(about.json).toMatchObject({ tags: ['#topic'], outline: [{ level: 1, text: 'Alpha', line: 5 }], links: [{ target: 'Beta', resolved_path: 'Notes/Beta.md' }] });
      // The excluded diary links here too, and is not mentioned.
      expect(about.json.backlinks.map((backlink: { path: string }) => backlink.path)).toEqual(['Notes/Beta.md']);

      const created = await call(client, 'write_note', { path: 'Inbox/New.md', content: '# New\n' });
      expect(created.json).toMatchObject({ status: 'applied', path: 'Inbox/New.md' });
      expect(created.json.change_id).toMatch(/^c_/);
      expect(await t.read('Inbox/New.md')).toBe('# New\n');

      const edited = await call(client, 'edit_note', { path: 'Notes/Beta.md', edits: [{ old_text: 'Back to', new_text: 'Return to' }] });
      expect(edited.isError).toBe(false);
      expect(await t.read('Notes/Beta.md')).toBe('# Beta\n\nReturn to [[Alpha]] #project\n');

      expect((await call(client, 'append_to_note', { path: 'Inbox/New.md', content: 'appended', heading: 'Log' })).isError).toBe(false);
      expect(await t.read('Inbox/New.md')).toBe('# New\n\n## Log\n\nappended\n');

      const daily = await call(client, 'append_to_daily_note', { content: 'journal line', date: '2026-12-24' });
      expect(daily.json).toMatchObject({ status: 'applied', path: '2026-12-24.md', created: true });
      expect((await call(client, 'append_to_daily_note', { content: 'no date given' })).isError).toBe(true);

      const moved = await call(client, 'move_path', { from: 'Notes/Beta.md', to: 'Notes/Gamma.md' });
      expect(moved.json).toMatchObject({ status: 'applied', from: 'Notes/Beta.md', to: 'Notes/Gamma.md', updated_links_in: ['Notes/Alpha.md'], updated_links_elsewhere: 0 });
      expect(await t.read('Notes/Alpha.md')).toContain('See [[Gamma]].');

      // Failures are tool results the calling model can read, not protocol errors.
      const missing = await call(client, 'read_note', { path: 'Notes/Nope.md' });
      expect(missing).toMatchObject({ isError: true, text: 'Notes/Nope.md does not exist.' });
      const mismatch = await call(client, 'edit_note', { path: 'Notes/Alpha.md', edits: [{ old_text: 'not in the note', new_text: 'x' }] });
      expect(mismatch.isError).toBe(true);
      expect(mismatch.text).toContain('was not found');
      expect((await call(client, 'read_note', { path: 5 as unknown as string })).isError).toBe(true);
      expect((await call(client, 'write_note', { path: 'x.md', content: 'x', mode: 'force' })).isError).toBe(true);
      expect(await t.exists('x.md')).toBe(false);
    });
  }

  it('confines an outside agent exactly like the built-in one: hostile paths, symlinks, hidden and excluded folders', async () => {
    const t = await start();
    await vault(t);
    const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-outside-')));
    await fs.writeFile(path.join(outside, 'secret.md'), 'outside-secret-text\n');
    await fs.symlink(path.join(outside, 'secret.md'), path.join(t.vaultDir, 'Notes', 'link-out.md'));
    await fs.symlink(outside, path.join(t.vaultDir, 'Notes', 'out-dir'));
    await fs.symlink(path.join(t.vaultDir, '.obsidian'), path.join(t.vaultDir, 'Notes', 'cfg'));
    await fs.symlink(path.join(t.vaultDir, 'Private'), path.join(t.vaultDir, 'Notes', 'priv'));
    const client = await connect(t, 'legacy');
    const seen: string[] = [];
    const hostile = [
      '../outside.md',
      '/etc/passwd',
      'Notes\\Alpha.md',
      'C:/x.md',
      '.obsidian/app.json',
      '.trash/x.md',
      'Private/Diary.md',
      'Notes/link-out.md',
      'Notes/out-dir/secret.md',
      'Notes/cfg/app.json',
      'Notes/priv/Diary.md',
    ];
    try {
      for (const target of hostile) {
        for (const [name, args] of [
          ['read_note', { path: target }],
          ['get_note_info', { path: target }],
          ['write_note', { path: target, content: 'pwned', if_exists: 'overwrite' }],
          ['edit_note', { path: target, edits: [{ old_text: 'e', new_text: 'pwned' }] }],
          ['append_to_note', { path: target, content: 'pwned' }],
          ['move_path', { from: target, to: 'Notes/Stolen.md' }],
          ['move_path', { from: 'Notes/Beta.md', to: target }],
          ['list_files', { folder: target }],
        ] as Array<[string, Record<string, unknown>]>) {
          const result = await call(client, name, args);
          seen.push(result.text);
          expect(result.isError, `${name} ${target}`).toBe(true);
        }
      }
      for (const [name, args] of [
        ['list_files', { recursive: true }],
        ['search_vault', { query: 'needle' }],
        ['search_vault', { query: 'diary', scope: 'path' }],
        ['search_vault', { query: 'secret' }],
        ['get_note_info', { path: 'Notes/Alpha.md' }],
      ] as Array<[string, Record<string, unknown>]>) {
        seen.push((await call(client, name, args)).text);
      }
      expect((await call(client, 'write_note', { path: 'Notes/evil.js', content: 'x' })).isError).toBe(true);

      for (const text of seen) {
        for (const secret of ['diary-secret-text', 'config-secret-text', 'outside-secret-text']) expect(text.includes(secret), text.slice(0, 160)).toBe(false);
      }
      expect(await fs.readFile(path.join(outside, 'secret.md'), 'utf8')).toBe('outside-secret-text\n');
      expect(await fs.readdir(outside)).toEqual(['secret.md']);
      expect(await t.read('.obsidian/app.json')).toBe('{"note":"config-secret-text needle"}');
      expect(await t.read('Private/Diary.md')).toContain('diary-secret-text');
      expect(await t.exists('Notes/Stolen.md')).toBe(false);
      expect(await t.exists('Notes/Beta.md')).toBe(true);
      // Nothing was written, so nothing was recorded.
      expect(await sessionsOf(t)).toEqual([]);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it('read-only mode does not offer the write tools and writes nothing', async () => {
    const t = await start({ writes: false });
    await t.write('Notes/Alpha.md', 'alpha\n');
    expect(await info(t)).toMatchObject({ writes: false });
    for (const era of ['legacy', 'modern'] as const) {
      const client = await connect(t, era);
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['list_files', 'read_note', 'search_vault', 'get_note_info']);
      expect(client.getInstructions()).toContain('read-only');
      expect((await call(client, 'read_note', { path: 'Notes/Alpha.md' })).json.content).toBe('alpha\n');
      // A client that calls a write tool anyway gets an error, whichever way the SDK reports it.
      const attempt = await call(client, 'write_note', { path: 'Notes/New.md', content: 'x' }).catch(() => ({ isError: true }));
      expect(attempt.isError).toBe(true);
    }
    expect(await t.exists('Notes/New.md')).toBe(false);
    expect(await sessionsOf(t)).toEqual([]);
  });

  it('works without a model key and with the built-in agent turned off; without storage it reads but does not write', async () => {
    const t = await start({}, { agent: { disabled: true } });
    expect(await (await t.agent('GET', '/status')).json()).toMatchObject({ keyConfigured: false, enabled: false });
    const client = await connect(t, 'legacy');
    expect((await call(client, 'write_note', { path: 'Works.md', content: 'yes' })).isError).toBe(false);
    expect(await t.read('Works.md')).toBe('yes');

    const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-blocked-')));
    await fs.writeFile(path.join(dataDir, 'agent'), 'not a folder');
    const blocked = await start({}, { dataDir });
    await blocked.write('Readable.md', 'still readable\n');
    const reader = await connect(blocked, 'legacy');
    expect((await call(reader, 'read_note', { path: 'Readable.md' })).json.content).toBe('still readable\n');
    // A write is never applied without its snapshot.
    const refused = await call(reader, 'write_note', { path: 'NoUndo.md', content: 'x' });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain('no storage for undo data');
    expect(await blocked.exists('NoUndo.md')).toBe(false);
  });
});

describe('writes are recorded and can be undone', () => {
  const eventsOf = (t: AgentTestServer, sessionId: string, count: number): Promise<AgentEvent[]> =>
    t.events(sessionId, { until: (_event, all) => all.filter((event) => event.type === 'turn.finished').length === count });

  it('lists what an outside agent changed, with diff, origin and undo through the agent API', async () => {
    const t = await start();
    await t.write('Plan.md', '# Plan\n\n- [ ] first\n');
    const changes: VaultChange[] = [];
    t.hakdoc.watcher.on('change', (change) => changes.push(change));
    const client = await connect(t, 'modern', undefined, 'Claude Code');
    await call(client, 'read_note', { path: 'Plan.md' });
    expect(await sessionsOf(t)).toEqual([]);

    const edit = await call(client, 'edit_note', { path: 'Plan.md', edits: [{ old_text: '- [ ] first', new_text: '- [x] first' }] });
    const create = await call(client, 'write_note', { path: 'Created.md', content: 'by the outside agent\n' });
    expect(edit.isError || create.isError).toBe(false);

    const sessions = await sessionsOf(t);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ kind: 'external', client: 'Claude Code', running: false, archived: false });
    expect(sessions[0]!.title).toMatch(/^Claude Code · \d{4}-\d{2}-\d{2}$/);
    const sessionId = sessions[0]!.id;

    const events = await eventsOf(t, sessionId, 2);
    const turns = events.filter((event) => event.type === 'turn.started');
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ userText: '', external: { client: 'Claude Code' }, writeMode: 'auto' });
    expect(events.map((event) => event.type).slice(0, 7)).toEqual(['turn.started', 'tool.started', 'tool.input', 'change.proposed', 'change.applied', 'tool.finished', 'turn.finished']);
    const proposed = events.filter((event): event is Extract<AgentEvent, { type: 'change.proposed' }> => event.type === 'change.proposed');
    expect(proposed[0]!.change).toMatchObject({ tool: 'edit_note', summary: 'Edit Plan.md (+1 −1)', id: edit.json.change_id });
    expect(proposed[0]!.change.files[0]!.diff).toContain('-- [ ] first\n+- [x] first');
    expect(events.filter((event) => event.type === 'turn.finished').every((event) => event.type === 'turn.finished' && event.undoable && event.reason === 'end_turn')).toBe(true);
    // Only writes are recorded: the read left no trace.
    expect(events.some((event) => event.type === 'tool.input' && event.name === 'read_note')).toBe(false);

    // Open clients learn of the write, attributed to the MCP path.
    const editTurn = turns[0]!.type === 'turn.started' ? turns[0]!.turnId : '';
    await expect.poll(() => changes.some((change) => change.path === 'Plan.md' && change.origin === `mcp:${editTurn}`)).toBe(true);

    const detail = await (await t.agent('GET', `/sessions/${sessionId}`)).json();
    expect(detail.turns).toHaveLength(2);
    expect(detail.turns[1]).toMatchObject({ undoable: true, reason: 'end_turn' });
    const full = await (await t.agent('GET', `/changes/${edit.json.change_id}`)).json();
    expect(full.files[0]).toEqual({ path: 'Plan.md', before: '# Plan\n\n- [ ] first\n', after: '# Plan\n\n- [x] first\n' });

    // Undo works at once: the latest write first, then the one before it.
    expect((await t.agent('POST', `/turns/${detail.turns[0].id}/undo`, {})).status).toBe(400);
    expect(await (await t.agent('POST', `/turns/${detail.turns[1].id}/undo`, {})).json()).toEqual({ restored: ['Created.md'], conflicts: [] });
    expect(await t.exists('Created.md')).toBe(false);
    expect(await t.read('.trash/Created.md')).toBe('by the outside agent\n');
    expect(await (await t.agent('POST', `/changes/${edit.json.change_id}/undo`, {})).json()).toEqual({ restored: ['Plan.md'], conflicts: [] });
    expect(await t.read('Plan.md')).toBe('# Plan\n\n- [ ] first\n');

    // It is a record, not a chat.
    const turn = await t.agent('POST', `/sessions/${sessionId}/turns`, { text: 'hello' });
    expect(turn.status).toBe(400);
    expect((await t.agent('PATCH', `/sessions/${sessionId}`, { model: 'claude-opus-5-6' })).status).toBe(400);
    expect((await t.agent('PATCH', `/sessions/${sessionId}`, { title: 'Evening edits' })).status).toBe(200);
    expect((await t.agent('DELETE', `/sessions/${sessionId}`)).status).toBe(200);
    expect(await sessionsOf(t)).toEqual([]);
  });

  it('refuses to replace a note that changed since the same client last read it, and needs exact text for an edit', async () => {
    const t = await start();
    await t.write('Plan.md', 'version one\n');
    const client = await connect(t, 'modern', undefined, 'Claude Code');
    await call(client, 'read_note', { path: 'Plan.md' });
    // The user edits the note in the app meanwhile.
    await t.write('Plan.md', 'version two, by the user\n');

    const overwrite = await call(client, 'write_note', { path: 'Plan.md', content: 'agent version\n', if_exists: 'overwrite' });
    expect(overwrite).toMatchObject({ isError: true, text: 'The file changed since it was read. Read it again and retry.' });
    const edit = await call(client, 'edit_note', { path: 'Plan.md', edits: [{ old_text: 'version one', new_text: 'agent version' }] });
    expect(edit.isError).toBe(true);
    expect(await t.read('Plan.md')).toBe('version two, by the user\n');

    // Each request is its own connection for the server: a new client object is still the same client.
    const again = await connect(t, 'modern', undefined, 'Claude Code');
    expect((await call(again, 'write_note', { path: 'Plan.md', content: 'agent version\n', if_exists: 'overwrite' })).isError).toBe(true);
    await call(again, 'read_note', { path: 'Plan.md' });
    expect((await call(client, 'write_note', { path: 'Plan.md', content: 'agent version\n', if_exists: 'overwrite' })).isError).toBe(false);
    expect(await t.read('Plan.md')).toBe('agent version\n');
    expect((await call(client, 'write_note', { path: 'Plan.md', content: 'x' })).text).toContain('already exists');
  });

  it('keeps concurrent writes apart: all apply, all are recorded, all can be undone', async () => {
    const t = await start();
    await t.write('Shared.md', 'start\n');
    const client = await connect(t, 'legacy');
    const results = await Promise.all([
      ...Array.from({ length: 8 }, (_unused, i) => call(client, 'append_to_note', { path: 'Shared.md', content: `line ${i}` })),
      ...Array.from({ length: 8 }, (_unused, i) => call(client, 'write_note', { path: `Each/${i}.md`, content: `file ${i}\n` })),
    ]);
    expect(results.every((result) => !result.isError)).toBe(true);
    const shared = (await t.read('Shared.md')).split('\n').filter(Boolean);
    expect(shared[0]).toBe('start');
    expect([...shared.slice(1)].sort()).toEqual(Array.from({ length: 8 }, (_unused, i) => `line ${i}`));
    expect((await fs.readdir(path.join(t.vaultDir, 'Each'))).sort()).toEqual(Array.from({ length: 8 }, (_unused, i) => `${i}.md`));

    const [session] = await sessionsOf(t);
    const detail = await (await t.agent('GET', `/sessions/${session!.id}`)).json();
    expect(detail.turns).toHaveLength(16);
    expect(new Set(detail.turns.flatMap((turn: { changeIds: string[] }) => turn.changeIds)).size).toBe(16);
    // Undo everything, newest first: the vault is back where it started.
    for (const turn of [...detail.turns].reverse()) {
      const undone = await (await t.agent('POST', `/turns/${turn.id}/undo`, {})).json();
      expect(undone.conflicts, turn.id).toEqual([]);
    }
    expect(await t.read('Shared.md')).toBe('start\n');
    expect(await fs.readdir(path.join(t.vaultDir, 'Each'))).toEqual([]);
  });

  it('a write interrupted by a crash is closed at start-up and stays undoable; a normal restart keeps undo too', async () => {
    const t = await start();
    await t.write('Plan.md', 'before\n');
    const client = await connect(t, 'legacy');
    const edit = await call(client, 'edit_note', { path: 'Plan.md', edits: [{ old_text: 'before', new_text: 'after' }] });
    expect(edit.isError).toBe(false);
    const [session] = await sessionsOf(t);
    const sessionId = session!.id;
    const turnId: string = (await (await t.agent('GET', `/sessions/${sessionId}`)).json()).turns[0].id;

    // What a crash between applying the write and recording its outcome leaves behind: the note is
    // changed, the change record says so, the session record still has the turn in progress and
    // the event log stops after the proposal.
    await t.hakdoc.agent.service.store.flush();
    const copy = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-agent-crash-')));
    await fs.cp(t.dataDir, copy, { recursive: true });
    const base = path.join(copy, 'agent', 'sessions', sessionId);
    const meta = JSON.parse(await fs.readFile(`${base}.json`, 'utf8'));
    meta.activeTurn = turnId;
    meta.turns = [{ id: turnId, startedAt: meta.turns[0].startedAt, firstSeq: meta.turns[0].firstSeq, changeIds: [], outputTokens: 0 }];
    await fs.writeFile(`${base}.json`, JSON.stringify(meta));
    const logged = (await fs.readFile(`${base}.events.jsonl`, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as AgentEvent);
    const kept = logged.slice(0, logged.findIndex((event) => event.type === 'change.proposed') + 1);
    await fs.writeFile(`${base}.events.jsonl`, kept.map((event) => JSON.stringify(event) + '\n').join(''));

    const crashed = await start({}, { dataDir: copy, server: { vaultDir: t.vaultDir } });
    const events = await crashed.events(sessionId, { until: (event) => event.type === 'turn.finished' });
    expect(events.find((event) => event.type === 'change.applied')).toMatchObject({ changeId: edit.json.change_id });
    expect(events.at(-1)).toMatchObject({ type: 'turn.finished', turnId, reason: 'error', detail: 'server_restarted', undoable: true });
    const detail = await (await crashed.agent('GET', `/sessions/${sessionId}`)).json();
    expect(detail.turns[0]).toMatchObject({ id: turnId, undoable: true, changeIds: [edit.json.change_id] });
    expect(await (await crashed.agent('POST', `/turns/${turnId}/undo`, {})).json()).toEqual({ restored: ['Plan.md'], conflicts: [] });
    expect(await t.read('Plan.md')).toBe('before\n');

    // And the ordinary case: write, restart, undo.
    const again = await call(await connect(crashed, 'legacy'), 'write_note', { path: 'Later.md', content: 'later\n' });
    expect(again.isError).toBe(false);
    const { dataDir, vaultDir } = crashed;
    await crashed.shutdown();
    servers.splice(servers.indexOf(crashed), 1);
    const restarted = await start({}, { dataDir, server: { vaultDir } });
    const turns = (await (await restarted.agent('GET', `/sessions/${sessionId}`)).json()).turns;
    expect(turns).toHaveLength(2);
    expect(await (await restarted.agent('POST', `/turns/${turns[1].id}/undo`, {})).json()).toEqual({ restored: ['Later.md'], conflicts: [] });
    expect(await restarted.exists('Later.md')).toBe(false);
  });

  it('a shutdown lets the write in progress finish and refuses later ones', async () => {
    const t = await start();
    const client = await connect(t, 'legacy');
    await call(client, 'list_files', {});
    // Two writes are accepted, then the shutdown begins before either has run.
    const { external } = t.hakdoc.agent.service;
    const signal = new AbortController().signal;
    const accepted = [
      external.callTool('test-agent', 'write_note', { path: 'InFlight.md', content: 'x' }, { writes: true, signal }),
      external.callTool('test-agent', 'append_to_note', { path: 'InFlight.md', content: 'y' }, { writes: true, signal }),
    ];
    await external.close();
    // `close` returned only after both were done.
    expect(await t.read('InFlight.md')).toBe('x\ny\n');
    expect((await Promise.all(accepted)).map((result) => result.isError)).toEqual([false, false]);
    const late = await call(client, 'write_note', { path: 'TooLate.md', content: 'x' });
    expect(late).toMatchObject({ isError: true });
    expect(late.text).toContain('shutting down');
    expect(await t.exists('TooLate.md')).toBe(false);
    // Every recorded turn is finished: nothing is left looking like work in progress.
    const [session] = await sessionsOf(t);
    const turns = (await (await t.agent('GET', `/sessions/${session!.id}`)).json()).turns;
    expect(turns.every((turn: { finishedAt?: number }) => typeof turn.finishedAt === 'number')).toBe(true);
  });

  it('keeps a bounded amount of undo data: the oldest records go, never the notes', async () => {
    const limits = { ...EXTERNAL_LIMITS };
    Object.assign(EXTERNAL_LIMITS, { undoableTurns: 3, turnsPerSession: 4, sessions: 2 });
    try {
      const t = await start();
      const client = await connect(t, 'legacy');
      for (let i = 0; i < 10; i++) expect((await call(client, 'write_note', { path: `n${i}.md`, content: `note ${i}\n` })).isError).toBe(false);

      // Ten writes, four per session, two sessions kept: the first session is gone from the list.
      const sessions = await sessionsOf(t);
      expect(sessions).toHaveLength(2);
      const turns = (await Promise.all(sessions.map(async (session) => (await (await t.agent('GET', `/sessions/${session.id}`)).json()).turns))).flat();
      expect(turns).toHaveLength(6);
      // Only the three newest writes can still be undone.
      expect(turns.filter((turn: { pruned?: boolean }) => !turn.pruned)).toHaveLength(3);
      const agentDir = path.join(t.dataDir, 'agent');
      expect(await fs.readdir(path.join(agentDir, 'snapshots'))).toHaveLength(3);
      expect(await fs.readdir(path.join(agentDir, 'changes'))).toHaveLength(3);
      expect((await fs.readdir(path.join(agentDir, 'sessions'))).filter((name) => name.endsWith('.json'))).toHaveLength(2);
      // Every note is still there.
      for (let i = 0; i < 10; i++) expect(await t.read(`n${i}.md`)).toBe(`note ${i}\n`);
    } finally {
      Object.assign(EXTERNAL_LIMITS, limits);
    }
  });
});

describe('limits', () => {
  it('limits the request rate, the write rate, the concurrency and the request size', async () => {
    const t = await start({ limits: { requestBurst: 4, requestsPerSecond: 0.001 } });
    const authorization = `Bearer ${(await info(t)).token}`;
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await post(t, { authorization })).status);
    expect(statuses).toEqual([200, 200, 200, 200, 429, 429]);
    const limited = await post(t, { authorization });
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    // A wrong token does not spend the owner's budget, and is not told about it.
    expect((await post(t, { authorization: 'Bearer wrong' })).status).toBe(401);

    const writer = await start({ limits: { writeBurst: 2, writesPerSecond: 0.001 } });
    const client = await connect(writer, 'legacy');
    const writes = [];
    for (let i = 0; i < 4; i++) writes.push(await call(client, 'write_note', { path: `w${i}.md`, content: 'x' }));
    expect(writes.map((result) => result.isError)).toEqual([false, false, true, true]);
    expect(writes[3]!.text).toContain('Too many changes');
    expect(await writer.exists('w2.md')).toBe(false);
    // Reads are not held back by the write limit.
    expect((await call(client, 'read_note', { path: 'w0.md' })).isError).toBe(false);

    const busy = await start({ limits: { concurrency: 0 } });
    const refused = await post(busy, { authorization: `Bearer ${(await info(busy)).token}` });
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('1');

    const small = await start({ limits: { maxRequestBytes: 2_000 } });
    const tooBig = await post(small, { authorization: `Bearer ${(await info(small)).token}` }, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'write_note', arguments: { path: 'Big.md', content: 'x'.repeat(5_000) } } });
    expect(tooBig.status).toBe(413);
    expect(await small.exists('Big.md')).toBe(false);
  });

  it('never shows the token anywhere but on the owner\'s route', async () => {
    const lines: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
      });
    }
    const t = await start();
    const { token } = await info(t);
    const client = await connect(t, 'modern');
    await call(client, 'write_note', { path: 'A.md', content: 'a' });
    await post(t, { authorization: 'Bearer wrong-token' });
    await post(t, { authorization: `Bearer ${token}` }, { jsonrpc: '2.0', id: 1, method: 'no/such/method' });
    const bodies: string[] = [];
    for (const route of ['/status', '/settings', '/sessions']) bodies.push(await (await t.agent('GET', route)).text());
    const [session] = await sessionsOf(t);
    bodies.push(JSON.stringify(await t.events(session!.id, { until: (event) => event.type === 'turn.finished' })));
    bodies.push(await (await t.call('GET', '/api/health')).text());
    bodies.push(await (await t.call('GET', '/api/secrets')).text());
    for (const text of [...bodies, ...lines]) expect(text.includes(token), text.slice(0, 100)).toBe(false);
    // In the data directory it is in exactly one file; in the vault nowhere.
    const holding: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if ((await fs.readFile(full, 'utf8')).includes(token)) holding.push(path.relative(t.dataDir, full));
      }
    };
    await walk(t.dataDir);
    await walk(t.vaultDir);
    expect(holding).toEqual(['mcp-token']);
  });
});
