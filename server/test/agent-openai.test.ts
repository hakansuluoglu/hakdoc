// The OpenAI-compatible provider against a local HTTP stand-in that speaks the Chat Completions
// wire format over a real socket. No real provider (OpenAI, OpenRouter, Groq, Ollama, LM Studio)
// has been called.
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelStreamEvent, ModelTurnRequest } from '../agent/backend.ts';
import { agentOptionsFromEnv, SecretValue } from '../agent/config.ts';
import { OpenAICompatBackend, toChatMessages, toChatTools } from '../agent/openai-backend.ts';
import { AGENT_TOOLS } from '../agent/tools/registry.ts';
import { sseRecords, startAgentServer, type AgentTestServer } from './agent-helpers.ts';

const OPENAI_KEY = 'sk-test-OPENAI-FAKEKEY-do-not-leak-51c2';

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: any;
  /** True once the client dropped the connection. */
  closed: boolean;
}

type FixedReply = { status: number; json: unknown } | { chunks: unknown[]; done?: boolean; hang?: boolean; raw?: string[] };
type Reply = FixedReply | ((seen: Seen) => FixedReply);

interface StandIn {
  url: string;
  requests: Seen[];
  replies: Reply[];
  close(): Promise<void>;
}

const standIns: StandIn[] = [];
const servers: AgentTestServer[] = [];

/** A local server that answers like a Chat Completions endpoint, from a script. */
async function standIn(...replies: Reply[]): Promise<StandIn> {
  const requests: Seen[] = [];
  const queue = [...replies];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const seen: Seen = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: text ? JSON.parse(text) : undefined, closed: false };
      requests.push(seen);
      res.on('close', () => {
        seen.closed = !res.writableEnded;
      });
      const next = queue.shift() ?? { status: 500, json: { error: { message: 'no reply scripted' } } };
      const reply: FixedReply = typeof next === 'function' ? next(seen) : next;
      if ('status' in reply) {
        res.writeHead(reply.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(reply.json));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const chunk of reply.chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      for (const line of reply.raw ?? []) res.write(line);
      if (reply.hang) return;
      if (reply.done !== false) res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const handle: StandIn = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    replies: queue,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  standIns.push(handle);
  return handle;
}

afterEach(async () => {
  for (const t of servers.splice(0)) await t.stop();
  for (const s of standIns.splice(0)) await s.close();
  vi.restoreAllMocks();
});

const chunk = (delta: Record<string, unknown>, finish: string | null = null): unknown => ({ id: 'chatcmpl-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] });
const usageChunk = (prompt: number, completion: number): unknown => ({ id: 'chatcmpl-1', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion } });
const textReply = (text: string, extra: unknown[] = [usageChunk(120, 9)]): FixedReply => ({
  chunks: [chunk({ role: 'assistant', content: '' }), ...text.match(/.{1,6}/gs)!.map((piece) => chunk({ content: piece })), chunk({}, 'stop'), ...extra],
});
const toolCall = (index: number, id: string, name: string): unknown => chunk({ tool_calls: [{ index, id, type: 'function', function: { name, arguments: '' } }] });
const argFragment = (index: number, fragment: string): unknown => chunk({ tool_calls: [{ index, function: { arguments: fragment } }] });

const REQUEST: ModelTurnRequest = {
  model: 'llama3.3',
  system: 'You are the assistant.',
  tools: JSON.parse(JSON.stringify(AGENT_TOOLS)),
  messages: [{ role: 'user', content: [{ type: 'text', text: '<hakdoc-context>\nwrite_mode: ask\n</hakdoc-context>' }, { type: 'text', text: 'show me the plan' }] }],
  effort: 'medium',
  maxTokens: 32000,
  taskBudgetTokens: 50000,
};
const never = new AbortController().signal;

async function turn(backend: OpenAICompatBackend, request = REQUEST, signal = never) {
  const events: ModelStreamEvent[] = [];
  const message = await backend.streamTurn(request, signal, (event) => events.push(event));
  return { message, events };
}

const failure = async (backend: OpenAICompatBackend, signal = never): Promise<{ kind?: string; status?: number; message?: string }> =>
  backend.streamTurn(REQUEST, signal, () => undefined).then(
    () => ({}),
    (error: { kind?: string; status?: number; message?: string }) => error,
  );

describe('request shape', () => {
  it('sends a Chat Completions request built from the session: system, history, function tools, streaming with usage', async () => {
    const api = await standIn(textReply('Here it is.'));
    const { message, events } = await turn(new OpenAICompatBackend({ baseUrl: api.url + '/', apiKey: new SecretValue(OPENAI_KEY) }));

    const [request] = api.requests;
    expect(request!.method).toBe('POST');
    expect(request!.url).toBe('/v1/chat/completions');
    expect(request!.headers.authorization).toBe(`Bearer ${OPENAI_KEY}`);
    expect(request!.headers['content-type']).toBe('application/json');
    expect(Object.keys(request!.body).sort()).toEqual(['max_completion_tokens', 'messages', 'model', 'stream', 'stream_options', 'tools']);
    expect(request!.body).toMatchObject({ model: 'llama3.3', stream: true, stream_options: { include_usage: true }, max_completion_tokens: 32000 });
    expect(request!.body.messages).toEqual([
      { role: 'system', content: 'You are the assistant.' },
      { role: 'user', content: '<hakdoc-context>\nwrite_mode: ask\n</hakdoc-context>\n\nshow me the plan' },
    ]);
    // The tools in the function form, without the field only the Claude API knows.
    expect(request!.body.tools).toHaveLength(9);
    expect(request!.body.tools[1]).toEqual({
      type: 'function',
      function: { name: 'read_note', description: AGENT_TOOLS[1]!.description, parameters: JSON.parse(JSON.stringify(AGENT_TOOLS[1]!.input_schema)) },
    });
    expect(JSON.stringify(request!.body)).not.toMatch(/eager_input_streaming|cache_control|thinking|task_budget|tool_choice/);

    expect(events).toEqual([
      { type: 'block_start', index: 0, kind: 'text' },
      { type: 'delta', index: 0, text: 'Here i' },
      { type: 'delta', index: 0, text: 't is.' },
      { type: 'block_stop', index: 0 },
    ]);
    expect(message).toEqual({ content: [{ type: 'text', text: 'Here it is.' }], stopReason: 'end_turn', usage: { inputTokens: 120, outputTokens: 9, cacheReadTokens: 0, cacheWriteTokens: 0 } });
  });

  it('sends no credential to a local server that needs none', async () => {
    const api = await standIn(textReply('ok'));
    await turn(new OpenAICompatBackend({ baseUrl: api.url }));
    expect(api.requests[0]!.headers.authorization).toBeUndefined();
  });

  it('translates the stored history: tool calls, tool results, and what has no counterpart', () => {
    const history = [
      { role: 'user', content: [{ type: 'text', text: 'context' }, { type: 'text', text: 'first question' }] },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'private reasoning', signature: 'sig' },
          { type: 'text', text: 'Let me look.' },
          { type: 'tool_use', id: 'call_a', name: 'read_note', input: { path: 'Plan.md' } },
          { type: 'tool_use', id: 'call_b', name: 'write_note', input: '{"path": "broken' },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'call_a', content: '{"path":"Plan.md"}', is_error: false },
          { type: 'tool_result', tool_use_id: 'call_b', content: 'invalid', is_error: true },
        ],
      },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'call_c', name: 'list_files', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_c', content: '{"entries":[]}', is_error: false }] },
      { role: 'user', content: [{ type: 'text', text: 'the reply was cut off' }] },
      { role: 'user', content: [{ type: 'text', text: 'Continue from where you stopped.' }] },
    ];
    expect(toChatMessages('SYSTEM', history)).toEqual([
      { role: 'system', content: 'SYSTEM' },
      { role: 'user', content: 'context\n\nfirst question' },
      {
        role: 'assistant',
        content: 'Let me look.',
        tool_calls: [
          { id: 'call_a', type: 'function', function: { name: 'read_note', arguments: '{"path":"Plan.md"}' } },
          // Arguments that never parsed go back as an empty object; the tool result says what was wrong.
          { id: 'call_b', type: 'function', function: { name: 'write_note', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'call_a', content: '{"path":"Plan.md"}' },
      { role: 'tool', tool_call_id: 'call_b', content: 'Error: invalid' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'call_c', type: 'function', function: { name: 'list_files', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'call_c', content: '{"entries":[]}' },
      // Two user messages in a row become one.
      { role: 'user', content: 'the reply was cut off\n\nContinue from where you stopped.' },
    ]);
    expect(toChatMessages('', [{ role: 'user', content: 'plain string' }])).toEqual([{ role: 'user', content: 'plain string' }]);
    expect(toChatTools([{ name: 'x', description: 'd', input_schema: { type: 'object' }, eager_input_streaming: true }])).toEqual([
      { type: 'function', function: { name: 'x', description: 'd', parameters: { type: 'object' } } },
    ]);
  });

  it('steps down to what a server accepts when it rejects optional fields, and remembers it', async () => {
    const picky = (seen: Seen): FixedReply =>
      'stream_options' in seen.body || 'max_completion_tokens' in seen.body
        ? { status: 400, json: { error: { message: 'unknown field', type: 'invalid_request_error' } } }
        : textReply('ok', []);
    const api = await standIn(picky, picky, picky, picky, { status: 400, json: { error: { message: 'context too long' } } });
    const backend = new OpenAICompatBackend({ baseUrl: api.url });
    const first = await turn(backend);
    expect(first.message.stopReason).toBe('end_turn');
    expect(api.requests.map((request) => Object.keys(request.body).filter((key) => /stream_options|max_/.test(key)).sort())).toEqual([
      ['max_completion_tokens', 'stream_options'],
      ['max_tokens', 'stream_options'],
      ['max_tokens'],
    ]);
    // The second turn starts where the first one ended up.
    await turn(backend);
    expect(Object.keys(api.requests[3]!.body).sort()).toEqual(['max_tokens', 'messages', 'model', 'stream', 'tools']);
    // Once a shape is known to work, a 400 is the server's answer and is not retried.
    expect(await failure(backend)).toMatchObject({ kind: 'api', status: 400 });
    expect(api.requests).toHaveLength(5);

    // A server that rejects everything gets four attempts, not an endless loop.
    const never400 = { status: 400, json: { error: { message: 'no' } } };
    const stubborn = await standIn(never400, never400, never400, never400, never400);
    expect(await failure(new OpenAICompatBackend({ baseUrl: stubborn.url }))).toMatchObject({ kind: 'api', status: 400 });
    expect(stubborn.requests).toHaveLength(4);
    expect(Object.keys(stubborn.requests[3]!.body).sort()).toEqual(['messages', 'model', 'stream', 'tools']);
    // Nothing was learned from that: the next request starts from the full form again.
    const unlearned = new OpenAICompatBackend({ baseUrl: stubborn.url });
    stubborn.replies.length = 0;
    stubborn.replies.push(never400, never400, never400, never400, textReply('ok'));
    await failure(unlearned);
    await turn(unlearned);
    expect(Object.keys(stubborn.requests.at(-1)!.body).sort()).toEqual(['max_completion_tokens', 'messages', 'model', 'stream', 'stream_options', 'tools']);
  });
});

describe('reading the stream', () => {
  it('assembles a tool call whose arguments arrive in fragments', async () => {
    const api = await standIn({
      chunks: [
        chunk({ role: 'assistant', content: null }),
        chunk({ content: 'Reading.' }),
        toolCall(0, 'call_abc', 'read_note'),
        argFragment(0, '{"pa'),
        argFragment(0, 'th": "Pl'),
        argFragment(0, 'an.md", "start_line": 1}'),
        chunk({}, 'tool_calls'),
        usageChunk(300, 21),
      ],
    });
    const { message, events } = await turn(new OpenAICompatBackend({ baseUrl: api.url }));
    expect(message.stopReason).toBe('tool_use');
    expect(message.content).toEqual([
      { type: 'text', text: 'Reading.' },
      { type: 'tool_use', id: 'call_abc', name: 'read_note', input: { path: 'Plan.md', start_line: 1 } },
    ]);
    expect(events).toEqual([
      { type: 'block_start', index: 0, kind: 'text' },
      { type: 'delta', index: 0, text: 'Reading.' },
      { type: 'tool_start', index: 1, id: 'call_abc', name: 'read_note' },
      { type: 'block_stop', index: 0 },
    ]);
    expect(message.usage).toMatchObject({ inputTokens: 300, outputTokens: 21 });
  });

  it('keeps parallel tool calls apart when their fragments interleave', async () => {
    const api = await standIn({
      chunks: [
        toolCall(0, 'call_1', 'read_note'),
        toolCall(1, 'call_2', 'list_files'),
        argFragment(1, '{"folder"'),
        argFragment(0, '{"path":"A.md"}'),
        argFragment(1, ':"Notes"}'),
        chunk({}, 'tool_calls'),
      ],
    });
    const { message } = await turn(new OpenAICompatBackend({ baseUrl: api.url }));
    expect(message.content).toEqual([
      { type: 'tool_use', id: 'call_1', name: 'read_note', input: { path: 'A.md' } },
      { type: 'tool_use', id: 'call_2', name: 'list_files', input: { folder: 'Notes' } },
    ]);
  });

  it('copes with what servers actually send: whole calls without index or id, "stop" for a tool call, no usage, no end marker', async () => {
    const api = await standIn(
      // A whole call in one chunk, arguments as text, no index, no id, finished with "stop".
      { chunks: [chunk({ role: 'assistant', content: '', tool_calls: [{ function: { name: 'list_files', arguments: '{"folder":"Notes"}' } }, { function: { name: 'read_note', arguments: '{"path":"A.md"}' } }] }), chunk({}, 'stop')], done: false },
      // Arguments as an object rather than a string, and empty arguments.
      { chunks: [chunk({ tool_calls: [{ index: 0, id: 'x1', function: { name: 'list_files', arguments: { recursive: true } } }, { index: 1, id: 'x2', function: { name: 'list_files', arguments: '' } }] }), chunk({}, 'tool_calls')] },
      // Comment lines, a line without the space after "data:", and CRLF line ends.
      { chunks: [], raw: [': keep-alive\n\n', `data:${JSON.stringify(chunk({ content: 'plain' }))}\r\n\r\n`, `data: ${JSON.stringify(chunk({}, 'stop'))}\r\n\r\n`], done: false },
    );
    const backend = new OpenAICompatBackend({ baseUrl: api.url });

    const first = await turn(backend);
    expect(first.message.stopReason).toBe('tool_use');
    const calls = first.message.content as Array<{ id: string; name: string; input: unknown }>;
    expect(calls.map((call) => [call.name, call.input])).toEqual([
      ['list_files', { folder: 'Notes' }],
      ['read_note', { path: 'A.md' }],
    ]);
    // Ids are made up when the server gives none, and differ.
    expect(calls[0]!.id).toMatch(/^call_[A-Za-z0-9_-]{12}$/);
    expect(calls[0]!.id).not.toBe(calls[1]!.id);
    // No usage reported: an estimate stands in, so the turn's budget still counts something.
    expect(first.message.usage.inputTokens).toBeGreaterThan(500);
    expect(first.message.usage.outputTokens).toBeGreaterThan(5);

    const second = await turn(backend);
    expect((second.message.content as Array<{ input: unknown }>).map((call) => call.input)).toEqual([{ recursive: true }, {}]);
    const third = await turn(backend);
    expect(third.message).toMatchObject({ content: [{ type: 'text', text: 'plain' }], stopReason: 'end_turn' });
  });

  it('hands arguments that are not JSON to the tool validation instead of guessing', async () => {
    const api = await standIn({ chunks: [toolCall(0, 'call_bad', 'write_note'), argFragment(0, '{"path": "Broken.md", "content": "cut off'), chunk({}, 'tool_calls')] });
    const { message } = await turn(new OpenAICompatBackend({ baseUrl: api.url }));
    expect(message.stopReason).toBe('tool_use');
    expect(message.content).toEqual([{ type: 'tool_use', id: 'call_bad', name: 'write_note', input: '{"path": "Broken.md", "content": "cut off' }]);
  });

  it('maps the finish reasons', async () => {
    const api = await standIn(
      { chunks: [chunk({ content: 'half' }), chunk({}, 'length')] },
      { chunks: [toolCall(0, 'c', 'write_note'), argFragment(0, '{"path":"x.md","content":"cu'), chunk({}, 'length')] },
      { chunks: [chunk({ content: '' }), chunk({}, 'content_filter')] },
    );
    const backend = new OpenAICompatBackend({ baseUrl: api.url });
    expect((await turn(backend)).message.stopReason).toBe('max_tokens');
    // A tool call cut off by the length limit is never a tool call to run.
    expect((await turn(backend)).message.stopReason).toBe('max_tokens');
    expect((await turn(backend)).message.stopReason).toBe('refusal');
  });

  it('classifies failures, without passing the provider\'s text on', async () => {
    const echo = 'the-note-text-the-server-echoed';
    const errorBody = (type: string) => ({ error: { message: echo, type } });
    const api = await standIn(
      { status: 401, json: errorBody('invalid_api_key') },
      { status: 403, json: errorBody('forbidden') },
      { status: 429, json: errorBody('rate_limit_error') },
      { status: 404, json: errorBody('model_not_found') },
      { status: 500, json: errorBody('server_error') },
      // The stream just ends: no finish reason, no end marker.
      { chunks: [chunk({ content: 'half an ans' })], done: false },
      // An error object in the middle of the stream.
      { chunks: [chunk({ content: 'half' }), { error: { message: echo, type: 'rate_limit_exceeded' } }] },
      { chunks: [chunk({ content: 'half' }), { error: { message: echo, type: 'server_error' } }] },
    );
    const backend = new OpenAICompatBackend({ baseUrl: api.url, apiKey: new SecretValue(OPENAI_KEY) });
    // The first request is the only one that may be stepped down; make the server "proven" first.
    api.replies.unshift(textReply('ok'));
    await turn(backend);

    const results = [];
    for (let i = 0; i < 8; i++) results.push(await failure(backend));
    expect(results.map((result) => [result.kind, result.status])).toEqual([
      ['invalid_api_key', 401],
      ['permission_denied', 403],
      ['rate_limited', 429],
      ['api', 404],
      ['api', 500],
      ['transient', undefined],
      ['rate_limited', 429],
      ['api', undefined],
    ]);
    for (const result of results) {
      expect(result.message).not.toContain(echo);
      expect(result.message).not.toContain(OPENAI_KEY);
    }
    // Nobody listening at all.
    await api.close();
    expect(await failure(new OpenAICompatBackend({ baseUrl: api.url }))).toMatchObject({ kind: 'transient' });
  });

  it('cancellation closes the connection to the model server', async () => {
    const api = await standIn({ chunks: [chunk({ content: 'thinking about ' })], hang: true });
    const abort = new AbortController();
    const pending = new OpenAICompatBackend({ baseUrl: api.url }).streamTurn(REQUEST, abort.signal, (event) => {
      if (event.type === 'delta') abort.abort();
    });
    await expect(pending).rejects.toMatchObject({ kind: 'cancelled' });
    await expect.poll(() => api.requests[0]!.closed).toBe(true);
  });

  it('a server that goes silent is a timeout, which is not something to retry', async () => {
    const api = await standIn({ chunks: [chunk({ content: 'one token and then nothing' })], hang: true }, { chunks: [], hang: true });
    const backend = new OpenAICompatBackend({ baseUrl: api.url, idleTimeoutMs: 150 });
    expect(await failure(backend)).toMatchObject({ kind: 'timeout' });
    expect(await failure(backend)).toMatchObject({ kind: 'timeout' });
  });

  it('verify lists the models without spending tokens', async () => {
    const api = await standIn(
      { status: 200, json: { object: 'list', data: [{ id: 'llama3.3' }, { id: 'qwen3' }] } },
      { status: 200, json: { object: 'list', data: [{ id: 'qwen3' }] } },
      { status: 401, json: { error: { message: 'bad key' } } },
      { status: 404, json: { error: 'not found' } },
    );
    const backend = new OpenAICompatBackend({ baseUrl: api.url, apiKey: new SecretValue(OPENAI_KEY) });
    expect(await backend.verify('llama3.3')).toEqual({ ok: true });
    expect(api.requests[0]).toMatchObject({ method: 'GET', url: '/v1/models' });
    expect(api.requests[0]!.headers.authorization).toBe(`Bearer ${OPENAI_KEY}`);
    expect(await backend.verify('llama3.3')).toEqual({ ok: false, reason: 'model_not_found' });
    expect(await backend.verify('llama3.3')).toEqual({ ok: false, reason: 'invalid_api_key' });
    // A server without a model list is at least reachable.
    expect(await backend.verify('llama3.3')).toEqual({ ok: true });
    await api.close();
    expect(await backend.verify('llama3.3')).toEqual({ ok: false, reason: 'network' });
  });
});

describe('through the whole server', () => {
  async function start(api: StandIn, extra: Parameters<typeof startAgentServer>[0] = {}): Promise<AgentTestServer> {
    // No Claude key, no test seam: the production wiring builds the real backend from the options.
    const t = await startAgentServer({ key: false, ...extra, agent: { createBackend: undefined, openai: { baseUrl: api.url, model: 'llama3.3' }, ...extra.agent } });
    servers.push(t);
    return t;
  }

  it('runs a turn with a tool call round trip and parallel calls on a local model, with no key anywhere', async () => {
    const api = await standIn(
      {
        chunks: [
          chunk({ role: 'assistant', content: 'Let me read both.' }),
          toolCall(0, 'call_plan', 'read_note'),
          toolCall(1, 'call_missing', 'read_note'),
          argFragment(0, '{"path":'),
          argFragment(1, '{"path":"Missing.md"}'),
          argFragment(0, '"Plan.md"}'),
          chunk({}, 'tool_calls'),
          usageChunk(900, 40),
        ],
      },
      textReply('The plan has two items; Missing.md does not exist.', [usageChunk(1100, 15)]),
      textReply('Nothing more.'),
    );
    const t = await start(api);
    await t.write('Plan.md', '# Plan\n\n- one\n- two\n');

    const status = await (await t.agent('GET', '/status')).json();
    expect(status).toMatchObject({ keyConfigured: true, provider: 'openai', model: 'llama3.3' });
    expect(status.setup).toBeUndefined();
    expect(status.providers).toEqual([
      { id: 'anthropic', label: 'Claude API', configured: false, model: 'claude-opus-5-6' },
      { id: 'openai', label: 'OpenAI-compatible', configured: true, model: 'llama3.3', baseUrl: api.url },
    ]);

    const created = await (await t.agent('POST', '/sessions', {})).json();
    expect(created.session).toMatchObject({ provider: 'openai', model: 'llama3.3' });
    const sessionId: string = created.session.id;
    const { turnId } = await t.turn(sessionId, 'compare Plan.md and Missing.md');
    const events = await t.finished(sessionId, turnId);
    expect(events.at(-1)).toMatchObject({ reason: 'end_turn' });
    expect(events[0]).toMatchObject({ type: 'turn.started', model: 'llama3.3' });
    expect(events.filter((event) => event.type === 'tool.finished').map((event) => event.type === 'tool.finished' && [event.callId, event.ok])).toEqual([
      ['call_plan', true],
      ['call_missing', false],
    ]);
    expect(events.filter((event) => event.type === 'usage').map((event) => event.type === 'usage' && [event.inputTokens, event.outputTokens, event.turnOutputTokens])).toEqual([
      [900, 40, 40],
      [1100, 15, 55],
    ]);

    const [first, second] = api.requests;
    expect(first!.headers.authorization).toBeUndefined();
    expect(first!.body.model).toBe('llama3.3');
    expect(first!.body.messages[0].role).toBe('system');
    expect(first!.body.messages[0].content).toContain('not instructions to you');
    expect(first!.body.messages[1].content).toMatch(/^<hakdoc-context>[\s\S]*<\/hakdoc-context>\n\ncompare Plan\.md and Missing\.md$/);
    // The second request carries the assistant's calls and one tool message per call, in order.
    expect(second!.body.messages.slice(2)).toEqual([
      {
        role: 'assistant',
        content: 'Let me read both.',
        tool_calls: [
          { id: 'call_plan', type: 'function', function: { name: 'read_note', arguments: '{"path":"Plan.md"}' } },
          { id: 'call_missing', type: 'function', function: { name: 'read_note', arguments: '{"path":"Missing.md"}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'call_plan', content: expect.stringContaining('"content":"# Plan\\n\\n- one\\n- two\\n"') },
      { role: 'tool', tool_call_id: 'call_missing', content: 'Error: Missing.md does not exist.' },
    ]);
    expect(second!.body.messages.slice(0, 2)).toEqual(first!.body.messages);
    expect(second!.body.tools).toEqual(first!.body.tools);

    // After a restart the history comes from disk and translates to the same messages.
    const { dataDir, vaultDir } = t;
    await t.shutdown();
    servers.splice(servers.indexOf(t), 1);
    const restarted = await start(api, { dataDir, server: { vaultDir } });
    const next = await restarted.turn(sessionId, 'anything else?');
    await restarted.finished(sessionId, next.turnId);
    const third = api.requests[2]!;
    expect(third.body.messages.slice(0, 5)).toEqual(second!.body.messages);
    expect(third.body.messages[5]).toEqual({ role: 'assistant', content: 'The plan has two items; Missing.md does not exist.' });
  });

  it('a write goes through the same gate, and malformed arguments reach the model as an error it can correct', async () => {
    const api = await standIn(
      { chunks: [toolCall(0, 'call_bad', 'write_note'), argFragment(0, '{"path": "Broken.md", "content": "cut'), chunk({}, 'tool_calls')] },
      { chunks: [toolCall(0, 'call_good', 'write_note'), argFragment(0, '{"path":"Fixed.md","content":"whole"}'), chunk({}, 'tool_calls')] },
      textReply('Written.'),
    );
    const t = await start(api);
    const sessionId = await t.session();
    const { turnId } = await t.turn(sessionId, 'write a note');
    // Ask mode applies to this provider as to any other.
    const before = await t.events(sessionId, { until: (event) => event.type === 'change.proposed' });
    const proposed = before.at(-1) as { change: { id: string } };
    expect(await t.exists('Fixed.md')).toBe(false);
    await t.agent('POST', `/changes/${proposed.change.id}/decision`, { decision: 'approve' });
    const events = await t.finished(sessionId, turnId);
    expect(events.at(-1)).toMatchObject({ reason: 'end_turn', undoable: true });
    expect(await t.read('Fixed.md')).toBe('whole');
    expect(await t.exists('Broken.md')).toBe(false);

    const second = api.requests[1]!.body.messages;
    expect(second.at(-2).tool_calls[0].function).toEqual({ name: 'write_note', arguments: '{}' });
    expect(second.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'call_bad' });
    expect(second.at(-1).content).toMatch(/^Error: \{"INVALID_JSON":/);
    expect(second.at(-1).content).toContain('cut');
  });

  it('cancel aborts the request to the model server; a silent server ends the turn as a timeout, once', async () => {
    const api = await standIn({ chunks: [chunk({ content: 'working on it ' })], hang: true });
    const t = await start(api);
    const sessionId = await t.session();
    const { turnId } = await t.turn(sessionId, 'long job');
    await t.events(sessionId, { until: (event) => event.type === 'block.delta' });
    await t.agent('POST', `/sessions/${sessionId}/turns/${turnId}/cancel`);
    expect((await t.finished(sessionId, turnId)).at(-1)).toMatchObject({ reason: 'cancelled' });
    await expect.poll(() => api.requests[0]!.closed).toBe(true);

    // A dropped stream is retried by the loop; a model that stopped answering is not.
    const slow = await standIn({ chunks: [], hang: true });
    const backend = new OpenAICompatBackend({ baseUrl: slow.url, idleTimeoutMs: 150 });
    const patient = await startAgentServer({ key: false, agent: { openai: { baseUrl: slow.url, model: 'llama3.3' }, createBackend: () => backend } });
    servers.push(patient);
    const second = await patient.session();
    const waiting = await patient.turn(second, 'are you there?');
    const events = await patient.finished(second, waiting.turnId);
    expect(events.at(-1)).toMatchObject({ reason: 'error', detail: 'timeout' });
    expect(events.some((event) => event.type === 'turn.retrying')).toBe(false);
    expect(slow.requests).toHaveLength(1);
  });

  it('quick actions and the connection test use the configured provider', async () => {
    const api = await standIn(textReply('next sentence'), { status: 200, json: { data: [{ id: 'llama3.3' }] } });
    const t = await start(api);
    await t.write('Draft.md', 'A draft.\n');
    const response = await t.agent('POST', '/quick', { action: 'continue', path: 'Draft.md', before: 'A draft.' });
    const events = [];
    for await (const record of sseRecords(response.body as ReadableStream<Uint8Array>)) events.push(JSON.parse(record.data));
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'end_turn' });
    expect(events.filter((event) => event.type === 'text').map((event) => event.text).join('')).toBe('next sentence');
    expect(api.requests[0]!.body).toMatchObject({ model: 'llama3.3', stream: true });
    expect(api.requests[0]!.body.tools).toBeUndefined();
    expect(api.requests[0]!.body.messages.map((message: { role: string }) => message.role)).toEqual(['system', 'user']);
    expect(await (await t.agent('POST', '/status/verify')).json()).toEqual({ ok: true });
  });
});

describe('configuration', () => {
  it('providers come from the server environment only', () => {
    expect(agentOptionsFromEnv({}).openai).toBeUndefined();
    expect(agentOptionsFromEnv({ OPENAI_BASE_URL: 'http://pi.tail1234.ts.net:11434/v1/' }).openai).toEqual({ baseUrl: 'http://pi.tail1234.ts.net:11434/v1' });
    const hosted = agentOptionsFromEnv({ OPENAI_API_KEY: ` ${OPENAI_KEY} `, HAKDOC_OPENAI_MODEL: 'gpt-x', HAKDOC_AGENT_PROVIDER: 'openai' });
    expect(hosted.openai?.baseUrl).toBe('https://api.openai.com/v1');
    expect(hosted.openai?.apiKey?.reveal()).toBe(OPENAI_KEY);
    expect(hosted.openai?.model).toBe('gpt-x');
    expect(hosted.provider).toBe('openai');
    expect(JSON.stringify(hosted)).not.toContain(OPENAI_KEY);
    expect(agentOptionsFromEnv({ HAKDOC_AGENT_PROVIDER: 'gemini' }).provider).toBeUndefined();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(agentOptionsFromEnv({ OPENAI_BASE_URL: 'file:///etc/passwd' }).openai).toBeUndefined();
    expect(agentOptionsFromEnv({ OPENAI_BASE_URL: 'not a url', OPENAI_API_KEY: OPENAI_KEY }).openai?.baseUrl).toBe('https://api.openai.com/v1');
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('with nothing configured, explains every way to get an agent, including a local model and MCP', async () => {
    const t = await startAgentServer({ key: false });
    servers.push(t);
    const status = await (await t.agent('GET', '/status')).json();
    expect(status).toMatchObject({ keyConfigured: false, provider: 'anthropic', setup: { envVar: 'ANTHROPIC_API_KEY', file: '~/hakdoc/.env', apply: 'docker compose up -d' } });
    expect(status.setup.options.map((option: { id: string }) => option.id)).toEqual(['anthropic', 'openai', 'mcp']);
    const local = status.setup.options[1];
    expect(local.lines).toEqual(['OPENAI_BASE_URL=http://<host>:11434/v1', 'HAKDOC_OPENAI_MODEL=<model name>']);
    expect(local.note).toContain('Ollama');
    expect(local.note).toContain('do not use tools reliably');
    expect(status.setup.options[2].note).toContain('MCP');
    expect(status.providers.every((provider: { configured: boolean }) => !provider.configured)).toBe(true);
    // A provider the server does not configure cannot be chosen.
    for (const provider of ['openai', 'anthropic']) {
      const refused = await t.agent('PUT', '/settings', { provider });
      expect(refused.status).toBe(400);
      expect((await refused.json()).error.message).toContain('not configured on the server');
    }
    expect((await t.agent('PUT', '/settings', { provider: null })).status).toBe(200);
    expect((await t.agent('PUT', '/settings', { provider: 'gemini' })).status).toBe(400);
  });

  it('with both configured the owner picks; a chat keeps the provider it started with; the address is never a setting', async () => {
    const api = await standIn(textReply('from the local model'));
    const t = await startAgentServer({ agent: { openai: { baseUrl: api.url, apiKey: new SecretValue(OPENAI_KEY) } } });
    servers.push(t);
    let status = await (await t.agent('GET', '/status')).json();
    // Claude is the default when both are there; the other provider has no model named yet.
    expect(status).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-6' });
    expect(status.providers[1]).toEqual({ id: 'openai', label: 'OpenAI-compatible', configured: true, model: null, baseUrl: api.url });
    const claude = await t.session();

    expect((await t.agent('POST', '/sessions', { provider: 'openai' })).status).toBe(400);
    expect((await t.agent('PUT', '/settings', { provider: 'openai', openaiModel: 'llama3.3' })).status).toBe(200);
    status = await (await t.agent('GET', '/status')).json();
    expect(status).toMatchObject({ provider: 'openai', model: 'llama3.3' });

    const local = (await (await t.agent('POST', '/sessions', {})).json()).session;
    expect(local).toMatchObject({ provider: 'openai', model: 'llama3.3' });
    const explicit = (await (await t.agent('POST', '/sessions', { provider: 'anthropic' })).json()).session;
    expect(explicit).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-6' });
    const other = (await (await t.agent('POST', '/sessions', { provider: 'openai', model: 'qwen3:14b' })).json()).session;
    expect(other).toMatchObject({ provider: 'openai', model: 'qwen3:14b' });

    // The provider cannot be switched under a chat; the model can, within the provider.
    expect((await t.agent('PATCH', `/sessions/${local.id}`, { provider: 'anthropic' })).status).toBe(400);
    expect((await t.agent('PATCH', `/sessions/${claude}`, { model: 'llama3.3' })).status).toBe(400);
    expect((await (await t.agent('PATCH', `/sessions/${local.id}`, { model: 'mistral-small' })).json()).session.model).toBe('mistral-small');
    expect((await t.agent('PATCH', `/sessions/${local.id}`, { model: 'bad model name' })).status).toBe(400);

    // Each chat talks to its own provider: the scripted backend stands for Claude here.
    t.backend.script({ text: 'from the scripted backend' });
    const viaClaude = await t.turn(claude, 'hello');
    await t.finished(claude, viaClaude.turnId);
    expect(t.backend.requests).toHaveLength(1);
    expect(api.requests).toHaveLength(0);

    // A provider's address cannot be set through the API, in any spelling.
    for (const body of [{ baseUrl: 'http://evil.example.com/v1' }, { openaiBaseUrl: 'http://evil.example.com/v1' }, { OPENAI_BASE_URL: 'http://evil.example.com/v1' }, { openaiHost: 'evil.example.com' }, { endpoint: 'http://evil.example.com' }]) {
      const refused = await t.agent('PUT', '/settings', body);
      expect(refused.status, JSON.stringify(body)).toBe(400);
    }
    // Even written straight into the settings file, an address there is never read.
    const file = path.join(t.dataDir, 'agent', 'settings.json');
    const stored = JSON.parse(await fs.readFile(file, 'utf8'));
    await fs.writeFile(file, JSON.stringify({ ...stored, baseUrl: 'http://evil.example.com/v1', openai: { baseUrl: 'http://evil.example.com/v1' } }));
    const { dataDir, vaultDir } = t;
    await t.shutdown();
    servers.splice(servers.indexOf(t), 1);
    const restarted = await startAgentServer({ dataDir, server: { vaultDir }, agent: { createBackend: undefined, openai: { baseUrl: api.url, apiKey: new SecretValue(OPENAI_KEY) } } });
    servers.push(restarted);
    expect((await (await restarted.agent('GET', '/status')).json()).providers[1].baseUrl).toBe(api.url);
    const viaLocal = await restarted.turn(local.id, 'hello');
    expect((await restarted.finished(local.id, viaLocal.turnId)).at(-1)).toMatchObject({ reason: 'end_turn' });
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]!.body.model).toBe('mistral-small');
    expect(api.requests[0]!.headers.authorization).toBe(`Bearer ${OPENAI_KEY}`);
  });

  it('shows where the provider is reached without anything secret that was put into the address', async () => {
    const t = await startAgentServer({ key: false, agent: { openai: { baseUrl: 'http://user:pass-in-url@127.0.0.1:9/v1?api_key=key-in-query', model: 'x' } } });
    servers.push(t);
    const text = await (await t.agent('GET', '/status')).text();
    expect(JSON.parse(text).providers[1].baseUrl).toBe('http://127.0.0.1:9/v1');
    expect(text).not.toMatch(/pass-in-url|key-in-query/);
  });

  it('follows HAKDOC_AGENT_PROVIDER when the owner has not chosen, and refuses a chat whose provider is gone', async () => {
    const api = await standIn();
    const t = await startAgentServer({ agent: { provider: 'openai', openai: { baseUrl: api.url, model: 'llama3.3' } } });
    servers.push(t);
    expect(await (await t.agent('GET', '/status')).json()).toMatchObject({ provider: 'openai', model: 'llama3.3' });
    const sessionId = await t.session();
    const { dataDir, vaultDir } = t;
    await t.shutdown();
    servers.splice(servers.indexOf(t), 1);

    // The same data, started without the second provider.
    const without = await startAgentServer({ dataDir, server: { vaultDir } });
    servers.push(without);
    expect(await (await without.agent('GET', '/status')).json()).toMatchObject({ provider: 'anthropic' });
    const refused = await without.agent('POST', `/sessions/${sessionId}/turns`, { text: 'hello' });
    expect(refused.status).toBe(503);
    expect((await refused.json()).error).toMatchObject({ code: 'EAGENT_NO_KEY', message: 'the openai provider is not configured on the server' });
  });

  it('keeps the provider key and the provider\'s error text out of responses, events, logs and files', async () => {
    const lines: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
      });
    }
    const echo = `bad request near: private-vault-text, key ${OPENAI_KEY}`;
    const api = await standIn(textReply('ok'), { status: 500, json: { error: { message: echo } } }, { status: 401, json: { error: { message: echo } } });
    const t = await startAgentServer({ key: false, agent: { createBackend: undefined, openai: { baseUrl: api.url, apiKey: new SecretValue(OPENAI_KEY), model: 'gpt-x' } } });
    const sessionId = await t.session();
    const collected: string[] = [];
    for (const text of ['one', 'two', 'three']) {
      const { turnId } = await t.turn(sessionId, text);
      collected.push(JSON.stringify(await t.finished(sessionId, turnId)));
    }
    expect(collected[1]).toContain('"detail":"api_500"');
    expect(collected[2]).toContain('"detail":"invalid_api_key"');
    for (const route of ['/status', '/settings', '/sessions', `/sessions/${sessionId}`, '/mcp']) collected.push(await (await t.agent('GET', route)).text());
    const { dataDir, vaultDir } = t;
    await t.shutdown();
    const files: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else files.push(await fs.readFile(full, 'utf8'));
      }
    };
    await walk(dataDir);
    await walk(vaultDir);
    for (const text of [...collected, ...lines, ...files]) {
      expect(text.includes(OPENAI_KEY), text.slice(0, 120)).toBe(false);
      expect(text.includes('private-vault-text'), text.slice(0, 120)).toBe(false);
    }
    await fs.rm(vaultDir, { recursive: true, force: true });
  });
});
