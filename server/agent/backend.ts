import Anthropic from '@anthropic-ai/sdk';
import type { Effort, VerifyResult } from '../../shared/agent/protocol.ts';
import type { SecretValue } from './config.ts';

/** One model request of a turn. `system`, `tools` and `messages` are sent exactly as given. */
export interface ModelTurnRequest {
  model: string;
  /** Frozen when the session was created. */
  system: string;
  /** Frozen when the session was created; raw tool definitions. */
  tools: unknown[];
  /** The session's append-only history: raw Messages API params. */
  messages: unknown[];
  effort: Effort;
  maxTokens: number;
  /** Advisory task budget; `null` leaves it (and its beta header) out. */
  taskBudgetTokens: number | null;
}

export type ModelStreamEvent =
  | { type: 'block_start'; index: number; kind: 'text' | 'thinking' }
  | { type: 'tool_start'; index: number; id: string; name: string }
  | { type: 'delta'; index: number; text: string }
  | { type: 'block_stop'; index: number };

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ModelMessage {
  /** Content blocks exactly as the API returned them (thinking blocks included), as plain JSON. */
  content: unknown[];
  stopReason: string | null;
  /** For a refusal: the category the API reported, when it gave one. */
  refusalCategory?: string;
  usage: ModelUsage;
}

/** A one-shot text request without tools (quick actions). */
export interface ModelTextRequest {
  model: string;
  system: string;
  prompt: string;
  effort: Effort;
  maxTokens: number;
}

export type BackendErrorKind =
  | 'cancelled'
  /** Nothing was stored for this request and issuing it again may work (dropped stream, unparseable tool input). */
  | 'transient'
  /** The server stopped answering. Not retried: a slow model would only be asked the same thing again. */
  | 'timeout'
  | 'invalid_api_key'
  | 'permission_denied'
  | 'rate_limited'
  | 'api';

/**
 * What a backend throws. It carries a classification and at most an HTTP status, never the
 * provider's message: those can echo request content, and nothing of a failure is passed on verbatim.
 */
export class BackendError extends Error {
  readonly kind: BackendErrorKind;
  readonly status?: number;

  constructor(kind: BackendErrorKind, status?: number) {
    super(`model backend: ${kind}${status === undefined ? '' : ` (${status})`}`);
    this.name = 'BackendError';
    this.kind = kind;
    this.status = status;
  }
}

/** The seam between the loop and a model provider. Tests install a scripted implementation. */
export interface ModelBackend {
  /**
   * Stream one model request. `onEvent` receives the blocks as they arrive; the promise resolves
   * with the complete message, or rejects with a `BackendError`. Aborting `signal` must stop the
   * upstream request.
   */
  streamTurn(request: ModelTurnRequest, signal: AbortSignal, onEvent: (event: ModelStreamEvent) => void): Promise<ModelMessage>;
  /** Stream plain text for a quick action. Resolves with the stop reason. */
  streamText(request: ModelTextRequest, signal: AbortSignal, onText: (text: string) => void): Promise<{ stopReason: string | null }>;
  /** Check the key and the model id without spending tokens. */
  verify(model: string): Promise<VerifyResult>;
}

type TurnParams = Anthropic.Beta.Messages.MessageCreateParamsStreaming | Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

/** The request of design/agent.md section 5.1, field for field. */
export function buildTurnParams(request: ModelTurnRequest): Omit<TurnParams, 'stream'> {
  const taskBudget = request.taskBudgetTokens;
  return {
    model: request.model,
    max_tokens: request.maxTokens,
    system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
    tools: request.tools as Anthropic.Beta.BetaTool[],
    messages: request.messages as Anthropic.Beta.BetaMessageParam[],
    // Automatic breakpoint on the conversation tail.
    cache_control: { type: 'ephemeral' },
    // Without `display` the thinking blocks arrive empty and the panel is silent between tool calls.
    thinking: { type: 'adaptive', display: 'summarized' },
    output_config: {
      effort: request.effort,
      ...(taskBudget === null ? {} : { task_budget: { type: 'tokens' as const, total: taskBudget } }),
    },
    ...(taskBudget === null ? {} : { betas: ['task-budgets-2026-03-13'] }),
  };
}

function classify(error: unknown, signal?: AbortSignal): BackendError {
  if (error instanceof BackendError) return error;
  if (signal?.aborted || error instanceof Anthropic.APIUserAbortError) return new BackendError('cancelled');
  if (error instanceof Anthropic.AuthenticationError) return new BackendError('invalid_api_key', 401);
  if (error instanceof Anthropic.PermissionDeniedError) return new BackendError('permission_denied', 403);
  if (error instanceof Anthropic.RateLimitError) return new BackendError('rate_limited', 429);
  if (error instanceof Anthropic.APIConnectionTimeoutError) return new BackendError('timeout');
  // The connection failed or dropped; the SDK has already used up its own retries for the request.
  if (error instanceof Anthropic.APIConnectionError) return new BackendError('transient');
  if (error instanceof Anthropic.APIError) {
    if (typeof error.status === 'number') return new BackendError('api', error.status);
    // An `error` event inside a stream has no HTTP status: classify it by its type.
    switch (error.type) {
      case 'authentication_error':
        return new BackendError('invalid_api_key', 401);
      case 'permission_error':
        return new BackendError('permission_denied', 403);
      case 'rate_limit_error':
        return new BackendError('rate_limited', 429);
      case 'overloaded_error':
        return new BackendError('api', 529);
      default:
        return new BackendError('api');
    }
  }
  // Not an API error at all: tool input the SDK could not parse, or a socket that broke mid-stream.
  return new BackendError('transient');
}

/** Plain-JSON copy: what is stored and sent back must not depend on SDK-internal object state. */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** The Claude API through `@anthropic-ai/sdk`. The only code that holds the key. */
export class AnthropicBackend implements ModelBackend {
  private readonly client: Anthropic;

  constructor(apiKey: SecretValue, options: { fetch?: typeof fetch; baseURL?: string; maxRetries?: number } = {}) {
    this.client = new Anthropic({
      apiKey: apiKey.reveal(),
      // The key from the server environment is the only credential: never an auth token or a
      // signed-in profile that happens to exist on the machine.
      authToken: null,
      // The SDK can log requests and responses (note text, in other words) when asked to through
      // its environment variable. Nothing of a conversation belongs in the server log.
      logLevel: 'off',
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.baseURL ? { baseURL: options.baseURL } : {}),
      ...(options.maxRetries === undefined ? {} : { maxRetries: options.maxRetries }),
    });
  }

  async streamTurn(request: ModelTurnRequest, signal: AbortSignal, onEvent: (event: ModelStreamEvent) => void): Promise<ModelMessage> {
    try {
      const stream = this.client.beta.messages.stream(buildTurnParams(request), { signal });
      const shown = new Set<number>();
      // The iteration and the final read are one unit: with eager input streaming a tool input the
      // SDK cannot parse rejects whichever of the two is being awaited.
      for await (const event of stream) {
        if (event.type === 'content_block_start') {
          const block = event.content_block;
          if (block.type === 'tool_use') {
            onEvent({ type: 'tool_start', index: event.index, id: block.id, name: block.name });
          } else if (block.type === 'text' || block.type === 'thinking') {
            shown.add(event.index);
            onEvent({ type: 'block_start', index: event.index, kind: block.type });
          }
        } else if (event.type === 'content_block_delta') {
          if (event.delta.type === 'text_delta') {
            onEvent({ type: 'delta', index: event.index, text: event.delta.text });
          } else if (event.delta.type === 'thinking_delta') {
            onEvent({ type: 'delta', index: event.index, text: event.delta.thinking });
          }
        } else if (event.type === 'content_block_stop') {
          if (shown.has(event.index)) onEvent({ type: 'block_stop', index: event.index });
        }
      }
      const message = await stream.finalMessage();
      const usage = message.usage;
      return {
        content: plain(message.content),
        stopReason: message.stop_reason,
        ...(message.stop_reason === 'refusal' && message.stop_details?.type === 'refusal' && message.stop_details.category
          ? { refusalCategory: String(message.stop_details.category) }
          : {}),
        usage: {
          inputTokens: usage.input_tokens,
          outputTokens: usage.output_tokens,
          cacheReadTokens: usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
        },
      };
    } catch (error) {
      throw classify(error, signal);
    }
  }

  async streamText(request: ModelTextRequest, signal: AbortSignal, onText: (text: string) => void): Promise<{ stopReason: string | null }> {
    try {
      const stream = this.client.messages.stream(
        {
          model: request.model,
          max_tokens: request.maxTokens,
          system: request.system,
          messages: [{ role: 'user', content: request.prompt }],
          thinking: { type: 'adaptive' },
          output_config: { effort: request.effort },
        },
        { signal },
      );
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') onText(event.delta.text);
      }
      const message = await stream.finalMessage();
      return { stopReason: message.stop_reason };
    } catch (error) {
      throw classify(error, signal);
    }
  }

  async verify(model: string): Promise<VerifyResult> {
    try {
      await this.client.models.retrieve(model);
      return { ok: true };
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError) return { ok: false, reason: 'invalid_api_key' };
      if (error instanceof Anthropic.PermissionDeniedError) return { ok: false, reason: 'permission_denied' };
      if (error instanceof Anthropic.NotFoundError) return { ok: false, reason: 'model_not_found' };
      return { ok: false, reason: 'network' };
    }
  }
}
