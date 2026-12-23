// The Anthropic backend against the real SDK, with `fetch` replaced by a canned one: what leaves the
// process and how a real event stream is read are checked without any network. Nothing here has
// run against the live API.
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnthropicBackend, BackendError, type ModelStreamEvent, type ModelTurnRequest } from '../agent/backend.ts';
import { SecretValue } from '../agent/config.ts';
import { AGENT_TOOLS } from '../agent/tools/registry.ts';
import { FAKE_KEY, startAgentServer, type AgentTestServer } from './agent-helpers.ts';

interface Recorded {
  url: string;
  method: string;
  headers: Headers;
  body: any;
  signal: AbortSignal | undefined;
}

type Reply = Response | Error | ((request: Recorded) => Response | Error | Promise<Response | Error>);

function sse(events: Array<Record<string, unknown>>, options: { hang?: boolean } = {}): (request: Recorded) => Response {
  return (request) => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events) controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
        if (!options.hang) controller.close();
        // A hanging stream ends only when the caller aborts, as an open connection would.
        else request.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream', 'request-id': 'req_test' } });
  };
}

function apiError(status: number, type: string, message: string): Response {
  return new Response(JSON.stringify({ type: 'error', error: { type, message } }), { status, headers: { 'content-type': 'application/json' } });
}

/** A `fetch` that plays replies in order and records every request. */
function cannedFetch(...replies: Reply[]): { fetch: typeof fetch; requests: Recorded[] } {
  const requests: Recorded[] = [];
  const fake = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    const text = typeof init?.body === 'string' ? init.body : '';
    const recorded: Recorded = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers,
      body: text ? JSON.parse(text) : undefined,
      signal: init?.signal ?? undefined,
    };
    requests.push(recorded);
    const reply = replies.shift();
    if (!reply) throw new Error('no canned reply left');
    const result = typeof reply === 'function' ? await reply(recorded) : reply;
    if (result instanceof Error) throw result;
    return result;
  };
  return { fetch: fake as typeof fetch, requests };
}

const usage = { input_tokens: 25, output_tokens: 1, cache_creation_input_tokens: 100, cache_read_input_tokens: 2000 };
const messageStart = { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage } };

/** A response with a thinking block, an empty thinking block, text and a tool call, ending in tool_use. */
const TOOL_USE_STREAM = [
  messageStart,
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'The user wants the plan. ' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'I should read it first.' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'EqQBCkgIARABGAIiQHNpZ25hdHVyZS1vbmU=' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'thinking', thinking: '', signature: '' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'signature_delta', signature: 'EqQBCkgIARABGAIiQHNpZ25hdHVyZS10d28=' } },
  { type: 'content_block_stop', index: 1 },
  { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'Reading ' } },
  { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'the plan.' } },
  { type: 'content_block_stop', index: 2 },
  { type: 'content_block_start', index: 3, content_block: { type: 'tool_use', id: 'toolu_01A', name: 'read_note', input: {} } },
  { type: 'content_block_delta', index: 3, delta: { type: 'input_json_delta', partial_json: '{"path": "Pl' } },
  { type: 'content_block_delta', index: 3, delta: { type: 'input_json_delta', partial_json: 'an.md", "start_line": 1}' } },
  { type: 'content_block_stop', index: 3 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 57 } },
  { type: 'message_stop' },
];

/** The assistant content the stream above stands for, as the API would expect it back. */
const TOOL_USE_CONTENT = [
  { type: 'thinking', thinking: 'The user wants the plan. I should read it first.', signature: 'EqQBCkgIARABGAIiQHNpZ25hdHVyZS1vbmU=' },
  { type: 'thinking', thinking: '', signature: 'EqQBCkgIARABGAIiQHNpZ25hdHVyZS10d28=' },
  { type: 'text', text: 'Reading the plan.' },
  { type: 'tool_use', id: 'toolu_01A', name: 'read_note', input: { path: 'Plan.md', start_line: 1 } },
];

function textStream(text: string, stopReason = 'end_turn', extra: Record<string, unknown> = {}): Array<Record<string, unknown>> {
  return [
    messageStart,
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null, ...extra }, usage: { output_tokens: 9 } },
    { type: 'message_stop' },
  ];
}

const REQUEST: ModelTurnRequest = {
  model: 'claude-opus-5-6',
  system: 'You are the assistant.',
  tools: JSON.parse(JSON.stringify(AGENT_TOOLS)),
  messages: [{ role: 'user', content: [{ type: 'text', text: 'show me the plan' }] }],
  effort: 'medium',
  maxTokens: 32000,
  taskBudgetTokens: null,
};

const backendWith = (canned: { fetch: typeof fetch }) => new AnthropicBackend(new SecretValue(FAKE_KEY), { fetch: canned.fetch, maxRetries: 0 });
const never = new AbortController().signal;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('request shape', () => {
  it('sends the request of design section 5.1 field for field, with the key and nothing else as credential', async () => {
    // Other credentials lying around on the machine must not be picked up.
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'token-that-must-not-be-used');
    vi.stubEnv('ANTHROPIC_API_KEY', 'env-key-that-must-not-be-used');
    const canned = cannedFetch(sse(TOOL_USE_STREAM));
    await backendWith(canned).streamTurn(REQUEST, never, () => undefined);

    const [request] = canned.requests;
    expect(request!.method).toBe('POST');
    expect(new URL(request!.url).origin + new URL(request!.url).pathname).toBe('https://api.anthropic.com/v1/messages');
    expect(request!.body).toEqual({
      model: 'claude-opus-5-6',
      max_tokens: 32000,
      system: [{ type: 'text', text: 'You are the assistant.', cache_control: { type: 'ephemeral' } }],
      tools: REQUEST.tools,
      messages: REQUEST.messages,
      cache_control: { type: 'ephemeral' },
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: 'medium' },
      stream: true,
    });
    expect(request!.body.tools).toHaveLength(9);
    expect(request!.body.tools.every((tool: { eager_input_streaming: boolean }) => tool.eager_input_streaming === true)).toBe(true);
    // None of the fields the current models reject.
    for (const forbidden of ['temperature', 'top_p', 'top_k', 'tool_choice', 'betas', 'stop_sequences']) expect(request!.body).not.toHaveProperty(forbidden);

    // SDK 1.25 sends the API key as a bearer credential; the key given to the backend is the only one in the request.
    expect(request!.headers.get('authorization')).toBe(`Bearer ${FAKE_KEY}`);
    expect(request!.headers.get('x-api-key')).toBeNull();
    expect(request!.headers.get('anthropic-beta')).toBeNull();
    expect(request!.headers.get('anthropic-version')).toBeTruthy();
    expect(JSON.stringify([...request!.headers])).not.toContain('must-not-be-used');
  });

  it('adds the task budget and its beta header only when a budget is set', async () => {
    const canned = cannedFetch(sse(textStream('ok')));
    await backendWith(canned).streamTurn({ ...REQUEST, taskBudgetTokens: 64000, effort: 'high' }, never, () => undefined);
    const [request] = canned.requests;
    expect(request!.body.output_config).toEqual({ effort: 'high', task_budget: { type: 'tokens', total: 64000 } });
    expect(request!.body.output_config.task_budget).not.toHaveProperty('remaining');
    expect(request!.headers.get('anthropic-beta')).toContain('task-budgets-2026-03-13');
    expect(request!.body).not.toHaveProperty('betas');
  });

  it('quick actions send one plain request: no tools, low effort, 4 000 tokens', async () => {
    const canned = cannedFetch(sse(textStream('Hello there')));
    const pieces: string[] = [];
    const result = await backendWith(canned).streamText(
      { model: 'claude-haiku-5-5', system: 'Be brief.', prompt: 'Continue this.', effort: 'low', maxTokens: 4000 },
      never,
      (text) => pieces.push(text),
    );
    expect(result).toEqual({ stopReason: 'end_turn' });
    expect(pieces.join('')).toBe('Hello there');
    expect(canned.requests[0]!.body).toEqual({
      model: 'claude-haiku-5-5',
      max_tokens: 4000,
      system: 'Be brief.',
      messages: [{ role: 'user', content: 'Continue this.' }],
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low' },
      stream: true,
    });
    expect(canned.requests[0]!.headers.get('authorization')).toBe(`Bearer ${FAKE_KEY}`);
  });

  it('verify asks for the model without spending tokens and maps the failures', async () => {
    const ok = cannedFetch(new Response(JSON.stringify({ id: 'claude-opus-5-6', type: 'model', display_name: 'Claude Opus 5.6' }), { status: 200, headers: { 'content-type': 'application/json' } }));
    expect(await backendWith(ok).verify('claude-opus-5-6')).toEqual({ ok: true });
    expect(ok.requests[0]!.method).toBe('GET');
    expect(new URL(ok.requests[0]!.url).pathname).toBe('/v1/models/claude-opus-5-6');
    expect(ok.requests[0]!.body).toBeUndefined();

    expect(await backendWith(cannedFetch(apiError(401, 'authentication_error', 'invalid x-api-key'))).verify('m')).toEqual({ ok: false, reason: 'invalid_api_key' });
    expect(await backendWith(cannedFetch(apiError(403, 'permission_error', 'no'))).verify('m')).toEqual({ ok: false, reason: 'permission_denied' });
    expect(await backendWith(cannedFetch(apiError(404, 'not_found_error', 'model: m'))).verify('m')).toEqual({ ok: false, reason: 'model_not_found' });
    expect(await backendWith(cannedFetch(new TypeError('fetch failed'))).verify('m')).toEqual({ ok: false, reason: 'network' });
  });
});

describe('reading the stream', () => {
  it('turns the API event stream into blocks and returns the content exactly as it has to go back', async () => {
    const canned = cannedFetch(sse(TOOL_USE_STREAM));
    const events: ModelStreamEvent[] = [];
    const message = await backendWith(canned).streamTurn(REQUEST, never, (event) => events.push(event));

    expect(events).toEqual([
      { type: 'block_start', index: 0, kind: 'thinking' },
      { type: 'delta', index: 0, text: 'The user wants the plan. ' },
      { type: 'delta', index: 0, text: 'I should read it first.' },
      { type: 'block_stop', index: 0 },
      // A thinking block can be empty (only its signature arrives); it is still a block.
      { type: 'block_start', index: 1, kind: 'thinking' },
      { type: 'block_stop', index: 1 },
      { type: 'block_start', index: 2, kind: 'text' },
      { type: 'delta', index: 2, text: 'Reading ' },
      { type: 'delta', index: 2, text: 'the plan.' },
      { type: 'block_stop', index: 2 },
      { type: 'tool_start', index: 3, id: 'toolu_01A', name: 'read_note' },
    ]);
    expect(message.stopReason).toBe('tool_use');
    expect(message.usage).toEqual({ inputTokens: 25, outputTokens: 57, cacheReadTokens: 2000, cacheWriteTokens: 100 });
    // Deep equality: no SDK-internal property, nothing dropped, nothing added.
    expect(message.content).toEqual(TOOL_USE_CONTENT);
    expect(JSON.parse(JSON.stringify(message.content))).toEqual(TOOL_USE_CONTENT);
  });

  it('reports a refusal with its category and other stop reasons as they are', async () => {
    const refusal = cannedFetch(sse(textStream('I cannot', 'refusal', { stop_details: { type: 'refusal', category: 'cyber', explanation: 'policy text' } })));
    expect(await backendWith(refusal).streamTurn(REQUEST, never, () => undefined)).toMatchObject({ stopReason: 'refusal', refusalCategory: 'cyber' });
    const cut = cannedFetch(sse(textStream('half', 'max_tokens')));
    expect((await backendWith(cut).streamTurn(REQUEST, never, () => undefined)).stopReason).toBe('max_tokens');
  });

  it('classifies failures without passing the provider\'s message on', async () => {
    const failure = async (reply: Reply): Promise<BackendError> => {
      const error = await backendWith(cannedFetch(reply))
        .streamTurn(REQUEST, never, () => undefined)
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
      expect(error).toBeInstanceOf(BackendError);
      return error as BackendError;
    };
    const echo = 'messages.0.content: the-note-text-the-api-echoed';
    expect(await failure(apiError(401, 'authentication_error', echo))).toMatchObject({ kind: 'invalid_api_key' });
    expect(await failure(apiError(403, 'permission_error', echo))).toMatchObject({ kind: 'permission_denied' });
    expect(await failure(apiError(429, 'rate_limit_error', echo))).toMatchObject({ kind: 'rate_limited' });
    expect(await failure(apiError(400, 'invalid_request_error', echo))).toMatchObject({ kind: 'api', status: 400 });
    expect(await failure(apiError(529, 'overloaded_error', echo))).toMatchObject({ kind: 'api', status: 529 });
    expect(await failure(new TypeError('fetch failed'))).toMatchObject({ kind: 'transient' });
    // An `error` event inside the stream has no HTTP status: it is classified by its type.
    const midStream = (type: string) => sse([messageStart, { type: 'error', error: { type, message: echo } }]);
    expect(await failure(midStream('overloaded_error'))).toMatchObject({ kind: 'api', status: 529 });
    expect(await failure(midStream('rate_limit_error'))).toMatchObject({ kind: 'rate_limited' });
    expect(await failure(midStream('api_error'))).toMatchObject({ kind: 'api', status: undefined });
    // A stream that just ends half-way is a dropped connection: worth another try.
    expect(await failure(sse(TOOL_USE_STREAM.slice(0, 4)))).toMatchObject({ kind: 'transient' });
    for (const reply of [apiError(400, 'invalid_request_error', echo), midStream('api_error')]) {
      expect((await failure(reply)).message).not.toContain('the-note-text');
    }
  });

  it('aborting the signal stops the request that is in flight', async () => {
    const canned = cannedFetch(sse(TOOL_USE_STREAM.slice(0, 3), { hang: true }));
    const abort = new AbortController();
    const events: ModelStreamEvent[] = [];
    const pending = backendWith(canned).streamTurn(REQUEST, abort.signal, (event) => {
      events.push(event);
      if (event.type === 'delta') abort.abort();
    });
    await expect(pending).rejects.toMatchObject({ kind: 'cancelled' });
    expect(canned.requests[0]!.signal?.aborted).toBe(true);
  });
});

describe('through the whole server', () => {
  let t: AgentTestServer | undefined;
  afterEach(async () => {
    await t?.stop();
    t = undefined;
  });

  it('sends the assistant turn back unchanged, also after a restart reads it from the session files', async () => {
    const canned = cannedFetch(sse(TOOL_USE_STREAM), sse(textStream('The plan has two items.')), sse(textStream('Nothing else.')));
    const createBackend = (key: SecretValue) => new AnthropicBackend(key, { fetch: canned.fetch, maxRetries: 0 });
    t = await startAgentServer({ agent: { createBackend } });
    await t.write('Plan.md', '# Plan\n\n- one\n- two\n');
    const sessionId = await t.session();
    const { turnId } = await t.turn(sessionId, 'show me the plan');
    const events = await t.finished(sessionId, turnId);
    expect(events.at(-1)).toMatchObject({ reason: 'end_turn' });
    expect(events.find((event) => event.type === 'usage')).toMatchObject({ inputTokens: 25, outputTokens: 57, cacheReadTokens: 2000, cacheWriteTokens: 100 });

    const [first, second] = canned.requests;
    expect(first!.headers.get('authorization')).toBe(`Bearer ${FAKE_KEY}`);
    expect(second!.body.messages).toHaveLength(3);
    expect(second!.body.messages[0]).toEqual(first!.body.messages[0]);
    // What the API sent is what it gets back: thinking with its signature, the empty thinking block, the tool call.
    expect(second!.body.messages[1]).toEqual({ role: 'assistant', content: TOOL_USE_CONTENT });
    expect(second!.body.messages[2].content).toHaveLength(1);
    expect(second!.body.messages[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_01A', is_error: false });
    expect(JSON.parse(second!.body.messages[2].content[0].content)).toMatchObject({ path: 'Plan.md', content: '# Plan\n\n- one\n- two\n' });
    // `system` and `tools` are byte-for-byte the same in every request of the session.
    expect(second!.body.system).toEqual(first!.body.system);
    expect(second!.body.tools).toEqual(first!.body.tools);

    // Restart: the history now comes from the JSON-lines file, not from memory.
    const { dataDir, vaultDir } = t;
    await t.shutdown();
    t = await startAgentServer({ dataDir, server: { vaultDir }, agent: { createBackend } });
    const next = await t.turn(sessionId, 'anything else?');
    await t.finished(sessionId, next.turnId);
    const third = canned.requests[2]!;
    expect(third.body.messages.slice(0, 3)).toEqual(second!.body.messages);
    expect(third.body.messages[3]).toEqual({ role: 'assistant', content: [{ type: 'text', text: 'The plan has two items.' }] });
    expect(third.body.system).toEqual(first!.body.system);
    expect(third.body.tools).toEqual(first!.body.tools);
    expect(JSON.stringify(third.body)).toBe(JSON.stringify({ ...third.body }));
  });

  it('the production wiring (no test seam) talks to the configured API address over a real connection', async () => {
    // A local stand-in for the API: the real SDK, the real HTTP client and a real socket, no internet.
    const received: Array<{ url: string; authorization: string | undefined; body: any }> = [];
    const replies = [TOOL_USE_STREAM, textStream('The plan has two items.')];
    const upstream = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        received.push({ url: req.url ?? '', authorization: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const event of replies.shift() ?? []) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        res.end();
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    try {
      t = await startAgentServer({ agent: { createBackend: undefined, baseUrl } });
      await t.write('Plan.md', '# Plan\n\n- one\n- two\n');
      const sessionId = await t.session();
      const { turnId } = await t.turn(sessionId, 'show me the plan');
      const events = await t.finished(sessionId, turnId);
      expect(events.at(-1)).toMatchObject({ reason: 'end_turn' });
      expect(received).toHaveLength(2);
      expect(received[0]!.url).toMatch(/^\/v1\/messages/);
      expect(received[0]!.authorization).toBe(`Bearer ${FAKE_KEY}`);
      expect(received[0]!.body).toMatchObject({ model: 'claude-opus-5-6', stream: true, thinking: { type: 'adaptive', display: 'summarized' } });
      expect(received[1]!.body.messages[1]).toEqual({ role: 'assistant', content: TOOL_USE_CONTENT });
    } finally {
      await new Promise((resolve) => upstream.close(resolve));
    }
  });

  it('cancel aborts the HTTP request to the API', async () => {
    const canned = cannedFetch(sse(TOOL_USE_STREAM.slice(0, 4), { hang: true }));
    t = await startAgentServer({ agent: { createBackend: (key) => new AnthropicBackend(key, { fetch: canned.fetch, maxRetries: 0 }) } });
    const sessionId = await t.session();
    const { turnId } = await t.turn(sessionId, 'think for a long time');
    await t.events(sessionId, { until: (event) => event.type === 'block.start' });
    expect(canned.requests[0]!.signal?.aborted).toBe(false);
    await t.agent('POST', `/sessions/${sessionId}/turns/${turnId}/cancel`);
    expect((await t.finished(sessionId, turnId)).at(-1)).toMatchObject({ reason: 'cancelled' });
    expect(canned.requests[0]!.signal?.aborted).toBe(true);
  });

  it('a tool input that arrives damaged never runs a tool', async () => {
    const toolCall = (partialJson: string) => [
      messageStart,
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_bad', name: 'write_note', input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: partialJson } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 20 } },
      { type: 'message_stop' },
    ];
    const canned = cannedFetch(
      // 1. JSON the SDK cannot parse at all (an unescaped quote): the request is issued again.
      sse(toolCall('{"path": "Broken.md", "content": "it said "quoted" and broke')),
      // 2. Input cut off mid-string: the SDK's tolerant parser hands over an object without `content`.
      sse(toolCall('{"path": "Broken.md", "content": "cut off in the mid')),
      sse(textStream('I will try again later.')),
    );
    t = await startAgentServer({ agent: { createBackend: (key) => new AnthropicBackend(key, { fetch: canned.fetch, maxRetries: 0 }) } });
    await t.agent('PUT', '/settings', { writeMode: 'auto' });
    const sessionId = await t.session();
    const { turnId } = await t.turn(sessionId, 'write it');
    const events = await t.finished(sessionId, turnId);

    expect(events.filter((event) => event.type === 'turn.retrying')).toHaveLength(1);
    // The retry sent exactly the same history: nothing of the failed attempt was stored.
    expect(canned.requests[1]!.body.messages).toEqual(canned.requests[0]!.body.messages);
    expect(events.find((event) => event.type === 'tool.finished')).toMatchObject({ callId: 'toolu_bad', ok: false, summary: 'Invalid input for write_note' });
    expect(events.some((event) => event.type === 'change.proposed')).toBe(false);
    expect(await t.exists('Broken.md')).toBe(false);
    // The model is told what it sent, in the shape the API documentation gives for invalid tool input.
    const result = canned.requests[2]!.body.messages[2].content[0];
    expect(result).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_bad', is_error: true });
    expect(JSON.parse(result.content)).toMatchObject({ INVALID_JSON: '{"path":"Broken.md"}' });
    expect(events.at(-1)).toMatchObject({ reason: 'end_turn' });
  });

  it('keeps the key and the provider\'s error text out of every response, event, log line and file', async () => {
    const lines: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
      });
    }
    const echo = `invalid request near: private-vault-text and key ${FAKE_KEY}`;
    const canned = cannedFetch(sse(TOOL_USE_STREAM), apiError(400, 'invalid_request_error', echo), apiError(401, 'authentication_error', echo));
    t = await startAgentServer({ agent: { createBackend: (key) => new AnthropicBackend(key, { fetch: canned.fetch, maxRetries: 0 }) } });
    await t.write('Plan.md', 'plan text\n');
    const sessionId = await t.session();
    const collected: string[] = [];
    const record = async (response: Promise<Response | { text(): Promise<string> }>): Promise<void> => {
      collected.push(await (await response).text());
    };

    const first = await t.turn(sessionId, 'show me the plan');
    collected.push(JSON.stringify(await t.finished(sessionId, first.turnId)));
    const second = await t.turn(sessionId, 'again');
    const events = await t.finished(sessionId, second.turnId);
    expect(events.at(-1)).toMatchObject({ reason: 'error', detail: 'invalid_api_key' });
    collected.push(JSON.stringify(events));
    await record(t.agent('GET', '/status'));
    await record(t.agent('GET', '/settings'));
    await record(t.agent('GET', '/sessions'));
    await record(t.agent('GET', `/sessions/${sessionId}`));
    await record(t.agent('POST', '/status/verify'));
    await record(t.call('GET', '/api/health'));
    await record(t.call('GET', '/api/secrets'));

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
    expect(files.length).toBeGreaterThan(3);
    for (const text of [...collected, ...lines, ...files]) {
      expect(text.includes(FAKE_KEY), text.slice(0, 120)).toBe(false);
      expect(text.includes('private-vault-text'), text.slice(0, 120)).toBe(false);
    }
    await fs.rm(vaultDir, { recursive: true, force: true });
    t = undefined;
  });
});
