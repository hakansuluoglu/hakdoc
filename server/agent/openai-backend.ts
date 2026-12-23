import http from 'node:http';
import https from 'node:https';
import { randomBytes } from 'node:crypto';
import type { VerifyResult } from '../../shared/agent/protocol.ts';
import { BackendError, type ModelBackend, type ModelMessage, type ModelStreamEvent, type ModelTextRequest, type ModelTurnRequest, type ModelUsage } from './backend.ts';
import type { SecretValue } from './config.ts';

export interface OpenAICompatOptions {
  /** Base URL of the API, ending before `/chat/completions` (for example `http://127.0.0.1:11434/v1`). Server configuration only. */
  baseUrl: string;
  /** Optional: a local server needs none. */
  apiKey?: SecretValue;
  /** Give up when the server sends nothing for this long. A model on small hardware can be slow to start. */
  idleTimeoutMs?: number;
}

const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60_000;
const MAX_ERROR_BODY_BYTES = 64 * 1024;

type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> }
  | { role: 'tool'; tool_call_id: string; content: string };

interface Block {
  type?: unknown;
  text?: unknown;
  id?: unknown;
  name?: unknown;
  input?: unknown;
  tool_use_id?: unknown;
  content?: unknown;
  is_error?: unknown;
}

function blocksOf(content: unknown): Block[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? (content as Block[]) : [];
}

/**
 * The session history is kept in one form whatever the provider (the block form the loop builds:
 * text, tool calls, tool results). This turns it into Chat Completions messages for one request.
 * Blocks that have no counterpart there (a model's stored reasoning) are left out.
 */
export function toChatMessages(system: string, messages: readonly unknown[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  if (system.trim() !== '') out.push({ role: 'system', content: system });
  for (const message of messages as Array<{ role?: unknown; content?: unknown }>) {
    const blocks = blocksOf(message.content);
    if (message.role === 'assistant') {
      const text = blocks.filter((block) => block.type === 'text' && typeof block.text === 'string').map((block) => block.text as string).join('');
      const calls = blocks
        .filter((block) => block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string')
        .map((block) => ({
          id: block.id as string,
          type: 'function' as const,
          // Arguments that never parsed are not sent back as they were: some servers refuse a
          // history whose arguments are not JSON. The tool result that follows says what was wrong.
          function: { name: block.name as string, arguments: block.input !== null && typeof block.input === 'object' ? JSON.stringify(block.input) : '{}' },
        }));
      out.push({ role: 'assistant', content: text === '' && calls.length > 0 ? null : text, ...(calls.length > 0 ? { tool_calls: calls } : {}) });
      continue;
    }
    const results = blocks.filter((block) => block.type === 'tool_result' && typeof block.tool_use_id === 'string');
    for (const result of results) {
      const text = typeof result.content === 'string' ? result.content : JSON.stringify(result.content ?? '');
      // There is no error flag on a tool message, so a failed call says so in words.
      out.push({ role: 'tool', tool_call_id: result.tool_use_id as string, content: result.is_error === true ? `Error: ${text}` : text });
    }
    const text = blocks.filter((block) => block.type === 'text' && typeof block.text === 'string').map((block) => block.text as string).join('\n\n');
    if (text === '' && results.length > 0) continue;
    const previous = out[out.length - 1];
    // Two user messages in a row (a turn after one whose reply was not kept) are sent as one:
    // some chat templates insist on alternating roles.
    if (previous?.role === 'user') previous.content += `\n\n${text}`;
    else out.push({ role: 'user', content: text });
  }
  return out;
}

/** The session's tool definitions in the function-tool form, without fields only the Claude API knows. */
export function toChatTools(tools: readonly unknown[]): Array<{ type: 'function'; function: { name: string; description: string; parameters: unknown } }> {
  return (tools as Array<{ name?: unknown; description?: unknown; input_schema?: unknown }>)
    .filter((tool) => typeof tool.name === 'string')
    .map((tool) => ({
      type: 'function' as const,
      function: { name: tool.name as string, description: typeof tool.description === 'string' ? tool.description : '', parameters: tool.input_schema ?? { type: 'object', properties: {} } },
    }));
}

/** Optional request fields, most complete first. A server that rejects a request is retried one step down. */
const COMPAT_LEVELS = [
  { streamOptions: true, limit: 'max_completion_tokens' },
  { streamOptions: true, limit: 'max_tokens' },
  { streamOptions: false, limit: 'max_tokens' },
  { streamOptions: false, limit: null },
] as const;

interface StreamedCall {
  id: string;
  name: string;
  args: string;
  started: boolean;
}

class TimeoutSignal extends Error {}

/**
 * A model provider that speaks the Chat Completions wire format with streaming and tool calls:
 * OpenAI itself, OpenRouter, Groq, and local servers such as Ollama and LM Studio.
 *
 * It has no stored reasoning, no prompt caching and no task budget; the loop needs none of them.
 * The base URL comes from the server's own configuration and never from a request.
 */
export class OpenAICompatBackend implements ModelBackend {
  private readonly baseUrl: string;
  private readonly apiKey: SecretValue | undefined;
  private readonly idleTimeoutMs: number;
  /** Index into `COMPAT_LEVELS` that this server is known, or assumed, to accept. */
  private level = 0;
  private proven = false;

  constructor(options: OpenAICompatOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  }

  async streamTurn(request: ModelTurnRequest, signal: AbortSignal, onEvent: (event: ModelStreamEvent) => void): Promise<ModelMessage> {
    const messages = toChatMessages(request.system, request.messages);
    const tools = toChatTools(request.tools);
    return this.complete(request.model, messages, tools, request.maxTokens, signal, onEvent);
  }

  async streamText(request: ModelTextRequest, signal: AbortSignal, onText: (text: string) => void): Promise<{ stopReason: string | null }> {
    const messages: ChatMessage[] = [
      { role: 'system', content: request.system },
      { role: 'user', content: request.prompt },
    ];
    const message = await this.complete(request.model, messages, [], request.maxTokens, signal, (event) => {
      if (event.type === 'delta') onText(event.text);
    });
    return { stopReason: message.stopReason };
  }

  async verify(model: string): Promise<VerifyResult> {
    try {
      const response = await this.send('GET', '/models', undefined, AbortSignal.timeout(20_000));
      const text = await response.text();
      if (response.status === 401) return { ok: false, reason: 'invalid_api_key' };
      if (response.status === 403) return { ok: false, reason: 'permission_denied' };
      // Not every compatible server lists its models; one that answers at all is reachable.
      if (response.status < 200 || response.status >= 300) return response.status === 404 ? { ok: true } : { ok: false, reason: 'network' };
      const listed = (JSON.parse(text) as { data?: Array<{ id?: unknown }> }).data;
      if (!Array.isArray(listed)) return { ok: true };
      return listed.some((entry) => entry.id === model) ? { ok: true } : { ok: false, reason: 'model_not_found' };
    } catch {
      return { ok: false, reason: 'network' };
    }
  }

  private async complete(
    model: string,
    messages: ChatMessage[],
    tools: ReturnType<typeof toChatTools>,
    maxTokens: number,
    signal: AbortSignal,
    onEvent: (event: ModelStreamEvent) => void,
  ): Promise<ModelMessage> {
    // The step-down is tried per request and kept only when a request succeeds: a 400 for another
    // reason (a bad model name, a request the server cannot serve) must not strip the optional
    // fields from every later request.
    for (let level = this.level; ; ) {
      const compat = COMPAT_LEVELS[level] ?? COMPAT_LEVELS[COMPAT_LEVELS.length - 1]!;
      const body = {
        model,
        messages,
        stream: true,
        // `tool_choice` is left to its default ("auto" when tools are present): some servers do not accept the field.
        ...(tools.length > 0 ? { tools } : {}),
        ...(compat.streamOptions ? { stream_options: { include_usage: true } } : {}),
        ...(compat.limit === null ? {} : { [compat.limit]: maxTokens }),
      };
      let response: StreamResponse;
      try {
        response = await this.send('POST', '/chat/completions', body, signal);
      } catch (error) {
        throw classifyTransport(error, signal);
      }
      if (response.status >= 200 && response.status < 300) {
        const message = await this.read(response, body, signal, onEvent);
        this.level = level;
        this.proven = true;
        return message;
      }
      const errorType = await errorTypeOf(response);
      // A request this server has never accepted may be carrying a field it does not know:
      // try again without the optional ones, one step at a time, and remember what worked.
      if ((response.status === 400 || response.status === 422) && !this.proven && level < COMPAT_LEVELS.length - 1) {
        level++;
        continue;
      }
      if (response.status === 401) throw new BackendError('invalid_api_key', 401);
      if (response.status === 403) throw new BackendError('permission_denied', 403);
      if (response.status === 429 || errorType === 'rate_limit_error' || errorType === 'rate_limit_exceeded') throw new BackendError('rate_limited', 429);
      throw new BackendError('api', response.status);
    }
  }

  /** Read a streamed completion: text deltas, tool calls that arrive in fragments, the finish reason and the usage. */
  private async read(response: StreamResponse, requestBody: unknown, signal: AbortSignal, onEvent: (event: ModelStreamEvent) => void): Promise<ModelMessage> {
    let text = '';
    let textOpen = false;
    const calls: StreamedCall[] = [];
    let finish: string | null = null;
    let done = false;
    let usage: { prompt_tokens?: unknown; completion_tokens?: unknown; prompt_tokens_details?: { cached_tokens?: unknown } } | null = null;

    const handle = (data: string): void => {
      if (data === '[DONE]') {
        done = true;
        return;
      }
      let chunk: {
        error?: { type?: unknown; code?: unknown };
        usage?: typeof usage;
        choices?: Array<{ delta?: { content?: unknown; tool_calls?: unknown }; finish_reason?: unknown }>;
      };
      try {
        chunk = JSON.parse(data) as typeof chunk;
      } catch {
        return; // A keep-alive or a line that is not for us.
      }
      if (chunk.error) {
        const kind = String(chunk.error.type ?? chunk.error.code ?? '');
        throw new BackendError(/rate_limit/.test(kind) ? 'rate_limited' : 'api', /rate_limit/.test(kind) ? 429 : undefined);
      }
      if (chunk.usage) usage = chunk.usage;
      // The last chunk of a stream that reports usage has no choices at all.
      const choice = chunk.choices?.[0];
      if (!choice) return;
      const delta = choice.delta ?? {};
      if (typeof delta.content === 'string' && delta.content !== '') {
        if (!textOpen) {
          textOpen = true;
          onEvent({ type: 'block_start', index: 0, kind: 'text' });
        }
        text += delta.content;
        onEvent({ type: 'delta', index: 0, text: delta.content });
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const raw of delta.tool_calls as Array<{ index?: unknown; id?: unknown; function?: { name?: unknown; arguments?: unknown } }>) {
          // Servers that send a whole call in one chunk often leave the index out.
          const continues = calls.length > 0 && !raw.id && !raw.function?.name;
          const index = typeof raw.index === 'number' ? raw.index : continues ? calls.length - 1 : calls.length;
          const call = (calls[index] ??= { id: '', name: '', args: '', started: false });
          if (typeof raw.id === 'string' && raw.id !== '') call.id = raw.id;
          const name = raw.function?.name;
          if (typeof name === 'string' && name !== '' && call.name === '') call.name = name;
          const fragment = raw.function?.arguments;
          if (typeof fragment === 'string') call.args += fragment;
          else if (fragment !== null && typeof fragment === 'object') call.args = JSON.stringify(fragment);
          if (!call.started && call.name !== '') {
            call.started = true;
            if (call.id === '') call.id = `call_${randomBytes(9).toString('base64url')}`;
            onEvent({ type: 'tool_start', index: index + 1, id: call.id, name: call.name });
          }
        }
      }
      if (typeof choice.finish_reason === 'string') finish = choice.finish_reason;
    };

    try {
      let buffer = '';
      for await (const piece of response.chunks()) {
        buffer += piece;
        for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n')) {
          const line = buffer.slice(0, end).replace(/\r$/, '');
          buffer = buffer.slice(end + 1);
          if (line.startsWith('data:')) handle(line.slice(5).trimStart());
        }
      }
      if (buffer.startsWith('data:')) handle(buffer.slice(5).trim());
    } catch (error) {
      if (error instanceof BackendError) throw error;
      throw classifyTransport(error, signal);
    }
    if (textOpen) onEvent({ type: 'block_stop', index: 0 });
    const complete = calls.filter((call) => call.name !== '');
    // Neither a finish reason nor the end marker: the connection was cut. Nothing was stored, so it can be asked again.
    if (finish === null && !done) throw new BackendError('transient');

    const content: unknown[] = [];
    if (text !== '') content.push({ type: 'text', text });
    for (const call of complete) {
      let input: unknown;
      try {
        input = call.args.trim() === '' ? {} : JSON.parse(call.args);
      } catch {
        // Kept as the text that arrived: it fails the tool's input validation, and the model is told what it sent.
        input = call.args;
      }
      content.push({ type: 'tool_use', id: call.id, name: call.name, input });
    }

    let stopReason: string;
    if (finish === 'length') stopReason = 'max_tokens';
    else if (finish === 'content_filter') stopReason = 'refusal';
    // Some servers finish with "stop" although the reply is a tool call.
    else if (complete.length > 0) stopReason = 'tool_use';
    else stopReason = 'end_turn';

    return { content, stopReason, usage: usageOf(usage, requestBody, text, complete) };
  }

  private send(method: 'GET' | 'POST', route: string, body: unknown, signal: AbortSignal): Promise<StreamResponse> {
    const headers: Record<string, string> = { Accept: method === 'POST' ? 'text/event-stream' : 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const key = this.apiKey?.reveal();
    if (key) headers.Authorization = `Bearer ${key}`;
    return openStream(method, this.baseUrl + route, headers, body === undefined ? undefined : JSON.stringify(body), signal, this.idleTimeoutMs);
  }
}

/** Usage as the server reported it, or an estimate when it reports none, so the turn budget still means something. */
function usageOf(
  reported: { prompt_tokens?: unknown; completion_tokens?: unknown; prompt_tokens_details?: { cached_tokens?: unknown } } | null,
  requestBody: unknown,
  text: string,
  calls: StreamedCall[],
): ModelUsage {
  const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
  const prompt = number(reported?.prompt_tokens);
  const completion = number(reported?.completion_tokens);
  const cached = Math.min(number(reported?.prompt_tokens_details?.cached_tokens) ?? 0, prompt ?? 0);
  // About four characters to a token: rough, but it keeps a server without usage inside the limits.
  const estimate = (characters: number): number => Math.ceil(characters / 4);
  return {
    inputTokens: prompt === null ? estimate(JSON.stringify(requestBody).length) : prompt - cached,
    outputTokens: completion ?? estimate(text.length + calls.reduce((sum, call) => sum + call.name.length + call.args.length, 0)),
    cacheReadTokens: cached,
    cacheWriteTokens: 0,
  };
}

function classifyTransport(error: unknown, signal: AbortSignal): BackendError {
  if (error instanceof BackendError) return error;
  if (signal.aborted) return new BackendError('cancelled');
  if (error instanceof TimeoutSignal) return new BackendError('timeout');
  return new BackendError('transient');
}

/** The `error.type` (or code) of an error body, for telling a rate limit from the rest. Nothing else of it is used. */
async function errorTypeOf(response: StreamResponse): Promise<string> {
  try {
    const parsed = JSON.parse(await response.text()) as { error?: { type?: unknown; code?: unknown } };
    return String(parsed.error?.type ?? parsed.error?.code ?? '');
  } catch {
    return '';
  }
}

interface StreamResponse {
  status: number;
  /** The body as it arrives. */
  chunks(): AsyncIterable<string>;
  /** The whole body, up to a cap (error bodies, model lists). */
  text(): Promise<string>;
}

/**
 * One HTTP request whose response is read as a stream. Node's own HTTP client rather than `fetch`:
 * `fetch` gives up after five minutes without data and that limit cannot be changed without another
 * dependency, while a model on a small machine can take longer than that to produce its first token.
 */
function openStream(method: string, url: string, headers: Record<string, string>, body: string | undefined, signal: AbortSignal, idleTimeoutMs: number): Promise<StreamResponse> {
  return new Promise((resolve, reject) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch (error) {
      reject(error);
      return;
    }
    const transport = target.protocol === 'https:' ? https : http;
    let timedOut = false;
    const request = transport.request(target, { method, headers: { ...headers, ...(body === undefined ? {} : { 'Content-Length': String(Buffer.byteLength(body)) }) }, signal }, (response) => {
      response.setEncoding('utf8');
      // A stream cut by the idle timeout must be told apart from one the network dropped.
      async function* chunks(): AsyncGenerator<string> {
        try {
          for await (const piece of response as AsyncIterable<string>) yield piece;
        } catch (error) {
          throw timedOut ? new TimeoutSignal('no data from the model server') : error;
        }
      }
      resolve({
        status: response.statusCode ?? 0,
        chunks,
        async text() {
          let out = '';
          for await (const piece of chunks()) {
            if (out.length < MAX_ERROR_BODY_BYTES) out += piece;
          }
          return out;
        },
      });
    });
    request.setTimeout(idleTimeoutMs, () => {
      timedOut = true;
      request.destroy(new TimeoutSignal('no data from the model server'));
    });
    request.on('error', reject);
    request.end(body);
  });
}
