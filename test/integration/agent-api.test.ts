// The browser client's agent module, exercised against a real server with a scripted model backend.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '../../web/src/server/api';
import { AgentApi, agentErrorCode, claudeCodeMcpCommand, mcpEndpointUrl, type AgentEvent, type StreamState } from '../../web/src/server/agent-api';
import { deferred, reduceBlocks, startAgentServer, type AgentTestServer } from '../../server/test/agent-helpers.ts';

let t: AgentTestServer;
let api: AgentApi;

beforeAll(async () => {
  t = await startAgentServer();
  api = new AgentApi(t.base, 'tab-1');
  await t.write('Plan.md', '# Plan\n\n- [ ] first item\n');
});

afterAll(() => t.stop());

/** Follow a session and resolve when `until` matches. */
function follow(sessionId: string, until: (event: AgentEvent) => boolean, after = 0) {
  const events: AgentEvent[] = [];
  const states: StreamState[] = [];
  let done!: () => void;
  const finished = new Promise<void>((resolve) => {
    done = resolve;
  });
  const stream = api.events(sessionId, {
    after,
    onEvent: (event) => {
      events.push(event);
      if (until(event)) done();
    },
    onState: (state) => states.push(state),
  });
  return { events, states, stream, finished };
}

const turnFinished = (turnId: string) => (event: AgentEvent) => event.type === 'turn.finished' && event.turnId === turnId;

describe('AgentApi', () => {
  it('reads status and settings and manages sessions', async () => {
    const status = await api.status();
    expect(status).toMatchObject({ enabled: true, keyConfigured: true, storage: 'ok', model: 'claude-opus-5-6' });
    expect(await api.verify()).toEqual({ ok: true });
    const settings = await api.updateSettings({ effort: 'high', limits: { maxIterations: 10 } });
    expect(settings.effort).toBe('high');
    expect((await api.settings()).limits.maxIterations).toBe(10);
    await api.updateSettings({ effort: 'medium' });

    const session = await api.createSession({ writeMode: 'auto' });
    expect(session).toMatchObject({ writeMode: 'auto', running: false, lastSeq: 0 });
    expect((await api.sessions()).map((item) => item.id)).toContain(session.id);
    expect((await api.updateSession(session.id, { title: 'Renamed' })).title).toBe('Renamed');
    expect((await api.session(session.id)).session.title).toBe('Renamed');
    await api.deleteSession(session.id);
    expect((await api.sessions()).map((item) => item.id)).not.toContain(session.id);
  });

  it('raises the house error type with the agent\'s codes', async () => {
    const missing = await api.session('s_doesnotexist1').catch((error: unknown) => error);
    expect(missing).toBeInstanceOf(ApiError);
    expect(missing).toMatchObject({ code: 'ENOENT', status: 404 });

    const session = await api.createSession();
    const gate = deferred();
    t.backend.script({ text: 'busy', hold: gate.promise });
    const { turnId } = await api.sendTurn(session.id, { text: 'first' });
    const busy = await api.sendTurn(session.id, { text: 'second' }).catch((error: unknown) => error);
    expect(agentErrorCode(busy)).toBe('EAGENT_BUSY');
    expect((busy as ApiError).status).toBe(409);
    const following = follow(session.id, turnFinished(turnId));
    gate.resolve();
    await following.finished;
    following.stream.close();

    const invalid = await api.sendTurn(session.id, { text: '' }).catch((error: unknown) => error);
    expect(agentErrorCode(invalid)).toBe('EINVAL');
    const offline = await new AgentApi('http://127.0.0.1:1', 'tab-x').status().catch((error: unknown) => error);
    expect(agentErrorCode(offline)).toBe('EOFFLINE');
    expect(agentErrorCode(new Error('other'))).toBeNull();
  });

  it('sends a turn, follows it, approves a change and undoes it', async () => {
    const session = await api.createSession();
    t.backend.script(
      { thinking: 'Tick the box.', tools: [{ id: 'toolu_1', name: 'edit_note', input: { path: 'Plan.md', edits: [{ old_text: '[ ]', new_text: '[x]' }] } }] },
      { text: 'Done: the first item is ticked.' },
    );
    const pending = follow(session.id, (event) => event.type === 'change.proposed');
    const { turnId, seq } = await api.sendTurn(session.id, {
      text: 'tick the first item',
      context: { activeFile: 'Plan.md', localTime: '2026-12-23T10:15:00+03:00', timeZone: 'Europe/Istanbul' },
    });
    await pending.finished;
    expect(pending.events[0]).toMatchObject({ type: 'turn.started', seq, turnId, userText: 'tick the first item' });
    const proposed = pending.events.at(-1) as Extract<AgentEvent, { type: 'change.proposed' }>;
    expect((await api.session(session.id)).pendingChanges.map((change) => change.id)).toEqual([proposed.change.id]);
    expect((await api.change(proposed.change.id)).files[0]).toMatchObject({ path: 'Plan.md', before: '# Plan\n\n- [ ] first item\n', after: '# Plan\n\n- [x] first item\n' });

    const rest = follow(session.id, turnFinished(turnId), pending.stream.lastSeq);
    pending.stream.close();
    expect(await api.decide(proposed.change.id, { decision: 'approve' })).toEqual({ status: 'applied' });
    await rest.finished;
    rest.stream.close();
    expect(await t.read('Plan.md')).toBe('# Plan\n\n- [x] first item\n');
    expect(rest.events.every((event) => event.seq > proposed.seq)).toBe(true);
    expect(reduceBlocks([...pending.events, ...rest.events]).map((block) => block.text)).toEqual(['Tick the box.', 'Done: the first item is ticked.']);
    expect(agentErrorCode(await api.decide(proposed.change.id, { decision: 'approve' }).catch((error: unknown) => error))).toBe('EAGENT_NOT_PENDING');

    expect(await api.undoTurn(turnId)).toEqual({ restored: ['Plan.md'], conflicts: [] });
    expect(await t.read('Plan.md')).toBe('# Plan\n\n- [ ] first item\n');
  });

  it('reconnects after a dropped connection and delivers every event exactly once', async () => {
    const session = await api.createSession();
    const gate = deferred();
    const paused = deferred();
    t.backend.script(
      { thinking: 'A thought before the connection drops.', text: 'This answer is interrupted in the middle and continues after the reconnect.', pauseInText: gate.promise, onPause: paused.resolve },
    );
    const following = follow(session.id, (event) => event.type === 'turn.finished');
    await expect.poll(() => following.stream.state).toBe('open');
    const { turnId } = await api.sendTurn(session.id, { text: 'answer slowly' });
    await paused.promise;
    await expect.poll(() => following.events.some((event) => event.type === 'block.delta' && event.blockId === '1.1')).toBe(true);
    const before = following.events.length;

    // The network goes away (as when an iPhone puts the page to sleep) while the turn keeps running.
    t.hakdoc.server.closeAllConnections();
    await expect.poll(() => following.states.includes('waiting')).toBe(true);
    gate.resolve();
    await following.finished;
    following.stream.close();

    expect(following.states.slice(0, 2)).toEqual(['connecting', 'open']);
    expect(following.states.filter((state) => state === 'open').length).toBeGreaterThanOrEqual(2);
    expect(following.events.length).toBeGreaterThan(before);
    // In order, without repeats.
    const seqs = following.events.map((event) => event.seq);
    expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
    // The transcript is whole, and equals what a fresh replay of the stored log gives.
    expect(reduceBlocks(following.events).map((block) => block.text)).toEqual([
      'A thought before the connection drops.',
      'This answer is interrupted in the middle and continues after the reconnect.',
    ]);
    const replay = follow(session.id, turnFinished(turnId));
    await replay.finished;
    replay.stream.close();
    expect(reduceBlocks(replay.events)).toEqual(reduceBlocks(following.events));
    const structural = (events: AgentEvent[]) => events.filter((event) => event.type !== 'block.delta');
    expect(structural(following.events)).toEqual(structural(replay.events));
    expect(following.stream.lastSeq).toBe(replay.stream.lastSeq);
  });

  it('resumes from a given sequence number and stops for good on close', async () => {
    const session = await api.createSession();
    t.backend.script({ text: 'one' }, { text: 'two' });
    const first = await api.sendTurn(session.id, { text: 'first' });
    const one = follow(session.id, turnFinished(first.turnId));
    await one.finished;
    one.stream.close();
    expect(one.stream.state).toBe('closed');
    const seen = one.events.length;

    const second = await api.sendTurn(session.id, { text: 'second' });
    const two = follow(session.id, turnFinished(second.turnId), one.stream.lastSeq);
    await two.finished;
    two.stream.close();
    expect(two.events[0]).toMatchObject({ type: 'turn.started', turnId: second.turnId });
    expect(two.events.every((event) => event.seq > one.stream.lastSeq)).toBe(true);
    // The closed stream got nothing of the second turn.
    expect(one.events).toHaveLength(seen);
  });

  it('reports a session that is gone as an error and stops', async () => {
    const session = await api.createSession();
    const states: StreamState[] = [];
    const errors: ApiError[] = [];
    const stream = api.events(session.id, { onEvent: () => undefined, onState: (state) => states.push(state), onError: (error) => errors.push(error) });
    await expect.poll(() => stream.state).toBe('open');
    // Deleting the session ends its streams; the reconnect then finds it gone.
    await api.deleteSession(session.id);
    await expect.poll(() => errors.length, { timeout: 10_000 }).toBe(1);
    expect(errors[0]).toMatchObject({ code: 'ENOENT', status: 404 });
    expect(stream.state).toBe('closed');
  });

  it('shows the MCP connection details, rotates the token, and lists what an outside agent changed', async () => {
    const info = await api.mcp();
    expect(info).toMatchObject({ enabled: true, path: '/mcp', writes: true, tokenSource: 'file', url: `${t.base}/mcp` });
    expect(mcpEndpointUrl(info, 'https://pi.tail1234.ts.net:8443/')).toBe('https://pi.tail1234.ts.net:8443/mcp');
    expect(mcpEndpointUrl(info)).toBe(`${t.base}/mcp`);
    expect(claudeCodeMcpCommand('https://pi.tail1234.ts.net:8443/mcp', 'TOKEN')).toBe(
      'claude mcp add --transport http hakdoc https://pi.tail1234.ts.net:8443/mcp --header "Authorization: Bearer TOKEN"',
    );

    // An outside agent writes a note through the endpoint (a plain JSON-RPC call stands in for it here).
    const call = (token: string) =>
      fetch(`${t.base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'write_note', arguments: { path: 'FromOutside.md', content: 'hello\n' } } }),
      });
    expect((await call(info.token)).status).toBe(200);
    expect(await t.read('FromOutside.md')).toBe('hello\n');
    const external = (await api.sessions()).filter((session) => session.kind === 'external');
    expect(external).toHaveLength(1);
    const state = await api.session(external[0]!.id);
    expect(state.turns).toHaveLength(1);
    expect(state.turns[0]).toMatchObject({ undoable: true });
    expect(await api.undoTurn(state.turns[0]!.id)).toEqual({ restored: ['FromOutside.md'], conflicts: [] });
    expect(await t.exists('FromOutside.md')).toBe(false);

    const rotated = await api.rotateMcpToken();
    expect(rotated.token).not.toBe(info.token);
    expect((await call(info.token)).status).toBe(401);
    expect((await api.createSession({ provider: 'anthropic' })).provider).toBe('anthropic');
    expect(agentErrorCode(await api.createSession({ provider: 'openai' }).catch((error: unknown) => error))).toBe('EINVAL');
  });

  it('runs a quick action and can stop it', async () => {
    t.backend.quickText = ['Next ', 'sentence.'];
    const pieces: string[] = [];
    const done = await api.quick({ action: 'continue', path: 'Plan.md', before: '# Plan' }, { onText: (text) => pieces.push(text) });
    expect(done).toEqual({ type: 'done', reason: 'end_turn' });
    expect(pieces.join('')).toBe('Next sentence.');

    const refused = await api.quick({ action: 'continue', path: '.obsidian/app.json', before: '' }, { onText: () => undefined }).catch((error: unknown) => error);
    expect(agentErrorCode(refused)).toBe('EACCES');

    const gate = deferred();
    t.backend.quickHold = gate.promise;
    const abort = new AbortController();
    const stopped = api.quick(
      { action: 'continue', path: 'Plan.md', before: '# Plan' },
      {
        onText: () => abort.abort(),
        signal: abort.signal,
      },
    );
    expect(await stopped).toEqual({ type: 'error', code: 'cancelled', message: 'Stopped.' });
    gate.resolve();
    t.backend.quickHold = null;
  });
});
