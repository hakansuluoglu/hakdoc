import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentOptionsFromEnv } from '../agent/config.ts';
import { FAKE_KEY, startAgentServer, type AgentTestServer } from './agent-helpers.ts';
import { startTestServer } from './helpers.ts';

describe('no key configured', () => {
  let t: AgentTestServer;
  beforeAll(async () => {
    t = await startAgentServer({ key: false });
  });
  afterAll(() => t.stop());

  it('reports the not-configured state with setup instructions', async () => {
    const status = await (await t.agent('GET', '/status')).json();
    expect(status).toMatchObject({
      enabled: true,
      keyConfigured: false,
      storage: 'ok',
      provider: 'anthropic',
      model: 'claude-opus-5-6',
      effort: 'medium',
      writeMode: 'ask',
      setup: { envVar: 'ANTHROPIC_API_KEY', file: '~/hakdoc/.env', apply: 'docker compose up -d' },
    });
    expect(status.models.map((model: { id: string }) => model.id)).toEqual([
      'claude-opus-5-6',
      'claude-fable-5-2',
      'claude-sonnet-5-6',
      'claude-haiku-5-5',
    ]);
    expect(status.limits).toEqual({ maxOutputTokensPerTurn: 48000, maxIterations: 30 });
  });

  it('refuses turns, verification and quick actions with EAGENT_NO_KEY and calls no backend', async () => {
    const sessionId = await t.session();
    const turn = await t.agent('POST', `/sessions/${sessionId}/turns`, { text: 'hello' });
    expect(turn.status).toBe(503);
    expect((await turn.json()).error.code).toBe('EAGENT_NO_KEY');

    const verify = await t.agent('POST', '/status/verify');
    expect(verify.status).toBe(503);
    expect((await verify.json()).error.code).toBe('EAGENT_NO_KEY');

    await t.write('a.md', 'text');
    const quick = await t.agent('POST', '/quick', { action: 'summarize', path: 'a.md' });
    expect(quick.status).toBe(503);
    expect(t.backend.requests).toHaveLength(0);
    expect(t.backend.textRequests).toHaveLength(0);
  });

  it('leaves the rest of the server working', async () => {
    expect((await t.call('GET', '/api/health')).status).toBe(200);
    expect((await t.call('PUT', '/api/fs/file?path=still-works.md', 'ok')).status).toBe(200);
    expect((await t.agent('GET', '/sessions')).status).toBe(200);
    expect((await t.agent('GET', '/settings')).status).toBe(200);
  });
});

describe('status, settings and the request guard', () => {
  let t: AgentTestServer;
  beforeAll(async () => {
    t = await startAgentServer();
  });
  afterAll(() => t.stop());

  it('reports a configured key without ever returning it', async () => {
    const response = await t.agent('GET', '/status');
    const text = await response.text();
    const status = JSON.parse(text);
    expect(status.keyConfigured).toBe(true);
    expect(status.setup).toBeUndefined();
    expect(text).not.toContain(FAKE_KEY);
  });

  it('sits behind the API guard', async () => {
    const noHeader = await fetch(`${t.base}/api/agent/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(noHeader.status).toBe(403);
    const crossSite = await fetch(`${t.base}/api/agent/status`, { headers: { 'sec-fetch-site': 'cross-site' } });
    expect(crossSite.status).toBe(403);
    const foreignHost = await fetch(`${t.base}/api/agent/status`, { headers: { 'x-forwarded-host': 'evil.example.com' } });
    expect(foreignHost.status).toBe(403);
  });

  it('verifies the connection through the backend', async () => {
    expect(await (await t.agent('POST', '/status/verify')).json()).toEqual({ ok: true });
    t.backend.verifyResult = { ok: false, reason: 'invalid_api_key' };
    expect(await (await t.agent('POST', '/status/verify')).json()).toEqual({ ok: false, reason: 'invalid_api_key' });
  });

  it('merges, validates and stores settings, keeping unknown fields', async () => {
    const put = await t.agent('PUT', '/settings', {
      effort: 'high',
      writeMode: 'auto',
      excludedFolders: ['Journal/', '.obsidian'],
      limits: { maxIterations: 12 },
      futureField: { a: 1 },
    });
    expect(put.status).toBe(200);
    const saved = await put.json();
    expect(saved).toMatchObject({ effort: 'high', writeMode: 'auto', excludedFolders: ['Journal'], futureField: { a: 1 } });
    expect(saved.limits).toMatchObject({ maxIterations: 12, maxOutputTokensPerTurn: 48000 });

    const onDisk = JSON.parse(await fs.readFile(path.join(t.dataDir, 'agent', 'settings.json'), 'utf8'));
    expect(onDisk).toMatchObject({ version: 1, effort: 'high', futureField: { a: 1 } });
    expect(Object.keys(onDisk).some((key) => /key/i.test(key))).toBe(false);

    const status = await (await t.agent('GET', '/status')).json();
    expect(status).toMatchObject({ effort: 'high', writeMode: 'auto', limits: { maxIterations: 12 } });
  });

  it('rejects invalid settings and anything that looks like a key', async () => {
    for (const body of [
      { effort: 'extreme' },
      { limits: { taskBudgetTokens: 5000 } },
      { limits: { maxIterations: 0 } },
      { model: 'bad model id' },
      { excludedFolders: ['../outside'] },
      { apiKey: 'sk-ant-something' },
      [],
    ]) {
      const response = await t.agent('PUT', '/settings', body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect((await response.json()).error.code).toBe('EINVAL');
    }
  });

  it('answers unknown agent routes with the house 404', async () => {
    const response = await t.agent('GET', '/nope');
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe('ENOENT');
  });
});

describe('environment', () => {
  it('reads the key only from ANTHROPIC_API_KEY and applies the overrides', async () => {
    const options = agentOptionsFromEnv({ ANTHROPIC_API_KEY: ` ${FAKE_KEY} `, HAKDOC_AGENT_MODEL: 'claude-sonnet-5-6', HAKDOC_AGENT_ENABLED: '0' });
    expect(options.apiKey?.reveal()).toBe(FAKE_KEY);
    expect(options.model).toBe('claude-sonnet-5-6');
    expect(options.disabled).toBe(true);
    // The holder does not give the key away through any of the usual accidents.
    expect(JSON.stringify(options)).not.toContain(FAKE_KEY);
    expect(String(options.apiKey)).not.toContain(FAKE_KEY);
    expect(`${(await import('node:util')).inspect(options, { depth: 5 })}`).not.toContain(FAKE_KEY);

    expect(agentOptionsFromEnv({ ANTHROPIC_API_KEY: '   ' }).apiKey).toBeUndefined();
    expect(agentOptionsFromEnv({ ANTHROPIC_AUTH_TOKEN: 'tok', ANTHROPIC_PROFILE: 'default' }).apiKey).toBeUndefined();
  });

  it('applies HAKDOC_AGENT_MODEL and HAKDOC_AGENT_ENABLED=0 on top of the settings file', async () => {
    const t = await startAgentServer({ agent: { model: 'claude-opus-5-5', disabled: true } });
    try {
      const status = await (await t.agent('GET', '/status')).json();
      expect(status).toMatchObject({ enabled: false, model: 'claude-opus-5-5' });
      expect(status.models[0]).toEqual({ id: 'claude-opus-5-5', label: 'claude-opus-5-5' });
      const sessionId = await t.session();
      const turn = await t.agent('POST', `/sessions/${sessionId}/turns`, { text: 'hello' });
      expect(turn.status).toBe(403);
      expect((await turn.json()).error.code).toBe('EAGENT_DISABLED');
    } finally {
      await t.stop();
    }
  });

  it('reports unavailable storage and refuses turns, while the rest of the app works', async () => {
    const dataDir = await fs.realpath(await fs.mkdtemp(path.join((await import('node:os')).tmpdir(), 'hakdoc-blocked-')));
    // A file sits where the agent's folder should be, so it cannot be created.
    await fs.writeFile(path.join(dataDir, 'agent'), 'not a folder');
    const t = await startAgentServer({ dataDir });
    try {
      const status = await (await t.agent('GET', '/status')).json();
      expect(status.storage).toBe('unavailable');
      const created = await t.agent('POST', '/sessions', {});
      expect(created.status).toBe(503);
      expect((await created.json()).error.code).toBe('EAGENT_STORAGE');
      expect((await t.call('PUT', '/api/fs/file?path=ok.md', 'ok')).status).toBe(200);
    } finally {
      await t.stop();
    }
  });

  it('a server started without agent options is simply not configured', async () => {
    const t = await startTestServer();
    try {
      const status = await (await t.call('GET', '/api/agent/status')).json();
      expect(status.keyConfigured).toBe(false);
    } finally {
      await t.stop();
    }
  });
});
