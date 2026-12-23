/**
 * Typed client for the built-in agent's HTTP API (`/api/agent`, design/agent.md section 9 and
 * design/server-api.md). Transport only: no DOM and no UI state, so it also runs under Node in tests.
 * The panel is built on top of it.
 */
import type {
  AgentErrorCode,
  AgentEvent,
  AgentSettings,
  AgentSettingsPatch,
  AgentStatus,
  Change,
  ChangeContents,
  DecisionRequest,
  DecisionResult,
  Effort,
  McpInfo,
  ProviderId,
  QuickEvent,
  QuickRequest,
  SessionDetail,
  SessionSummary,
  TurnRecord,
  TurnRequest,
  UndoResult,
  VerifyResult,
  WriteMode,
} from '@shared/agent/protocol.ts';
import { ApiError, CLIENT_HEADER, type ApiErrorCode } from './api';

export type * from '@shared/agent/protocol.ts';

/** Every code an agent call can fail with: the house codes plus the agent's own. */
export type AgentApiErrorCode = ApiErrorCode | AgentErrorCode;

/** The error code of a failed agent call, or `null` when `error` is not an API error. */
export function agentErrorCode(error: unknown): AgentApiErrorCode | null {
  return error instanceof ApiError ? (error.code as AgentApiErrorCode) : null;
}

export interface SessionOptions {
  /** Which configured provider the chat uses; fixed once the chat exists. Default: the one in force. */
  provider?: ProviderId;
  model?: string;
  effort?: Effort;
  writeMode?: WriteMode;
}

export interface SessionState {
  session: SessionDetail;
  turns: TurnRecord[];
  /** Changes waiting for a decision right now (re-read after a reconnect). */
  pendingChanges: Change[];
}

/**
 * The MCP endpoint's address for the owner to copy. The page's own origin is the address the owner
 * really uses (a reverse proxy may not pass the port on to the server), so pass `location.origin`.
 */
export function mcpEndpointUrl(info: McpInfo, pageOrigin?: string): string {
  return pageOrigin ? pageOrigin.replace(/\/$/, '') + info.path : info.url;
}

/**
 * The command that adds the endpoint to Claude Code, in the form its documentation gives for a
 * remote HTTP server with an Authorization header.
 */
export function claudeCodeMcpCommand(url: string, token: string, name = 'hakdoc'): string {
  return `claude mcp add --transport http ${name} ${url} --header "Authorization: Bearer ${token}"`;
}

export type StreamState = 'connecting' | 'open' | 'waiting' | 'closed';

export interface EventStreamOptions {
  /** Sequence number of the last event the caller already has; `0` replays the whole session. */
  after?: number;
  onEvent(event: AgentEvent): void;
  /** `open`: connected and caught up from here on. `waiting`: lost, will reconnect by itself. */
  onState?(state: StreamState): void;
  /** The stream cannot continue (the session is gone, the request is refused). It is closed. */
  onError?(error: ApiError): void;
}

const MIN_RETRY_MS = 500;
const MAX_RETRY_MS = 15_000;
/** The server sends a comment line every 15 seconds; silence for this long means a dead connection. */
const SILENCE_LIMIT_MS = 45_000;

type FetchLike = typeof fetch;

async function errorFromResponse(response: Response): Promise<ApiError> {
  let code = 'EIO';
  let message = `HTTP ${response.status}`;
  let details: unknown;
  try {
    const parsed = (await response.json()) as { error?: { code?: string; message?: string; details?: unknown } };
    if (parsed.error?.code) code = parsed.error.code;
    if (parsed.error?.message) message = parsed.error.message;
    details = parsed.error?.details;
  } catch {
    // Not a JSON error body (a proxy in between, for example): keep the generic message.
  }
  // The agent's codes are not in `ApiErrorCode`; `agentErrorCode()` gives them back typed.
  return new ApiError(code as ApiErrorCode, message, response.status, details);
}

/**
 * Splits a `text/event-stream` body into records, however the bytes are chunked. `onRecord` gets the
 * `data` of each event; comment lines (the server's pings) only count as a sign of life.
 */
export function createEventStreamParser(onRecord: (record: { id?: string; event?: string; data: string }) => void): (chunk: string) => void {
  let buffer = '';
  let id: string | undefined;
  let event: string | undefined;
  let data: string[] = [];
  const dispatch = (): void => {
    if (data.length > 0) onRecord({ ...(id === undefined ? {} : { id }), ...(event === undefined ? {} : { event }), data: data.join('\n') });
    id = undefined;
    event = undefined;
    data = [];
  };
  return (chunk) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      let line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line === '') {
        dispatch();
        continue;
      }
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'data') data.push(value);
      else if (field === 'event') event = value;
      else if (field === 'id') id = value;
    }
  };
}

/**
 * A session's event stream that keeps itself connected. After any interruption (the phone went to
 * sleep, the network changed, the server restarted) it reconnects and asks for everything after
 * the last sequence number it delivered, so the caller sees every event exactly once, in order.
 */
export class AgentEventStream {
  /** Sequence number of the last event delivered to `onEvent`. */
  lastSeq: number;
  private stateValue: StreamState = 'closed';
  private stopped = false;
  private attempts = 0;
  private abort: AbortController | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastActivity = 0;
  private readonly url: (after: number) => string;
  private readonly headers: Record<string, string>;
  private readonly options: EventStreamOptions;
  private readonly fetchImpl: FetchLike;

  constructor(url: (after: number) => string, headers: Record<string, string>, options: EventStreamOptions, fetchImpl: FetchLike) {
    this.url = url;
    this.headers = headers;
    this.options = options;
    this.fetchImpl = fetchImpl;
    this.lastSeq = options.after ?? 0;
    void this.connect();
  }

  get state(): StreamState {
    return this.stateValue;
  }

  /** Stop for good. No callback fires after this returns. */
  close(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.clearTimers();
    this.abort?.abort();
    this.abort = null;
    this.stateValue = 'closed';
  }

  /**
   * Check the connection now: call when the page becomes visible again or the device comes back
   * online. Reconnects at once if the stream is waiting to retry, or if it has been silent for
   * longer than the server ever is (a connection the OS dropped while the app was in the background).
   */
  nudge(): void {
    if (this.stopped) return;
    if (this.stateValue === 'waiting') {
      this.clearTimers();
      void this.connect();
    } else if (this.stateValue === 'open' && Date.now() - this.lastActivity > SILENCE_LIMIT_MS / 3) {
      this.abort?.abort();
    }
  }

  private setState(state: StreamState): void {
    if (this.stopped || this.stateValue === state) return;
    this.stateValue = state;
    this.options.onState?.(state);
  }

  private clearTimers(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    if (this.silenceTimer !== null) clearTimeout(this.silenceTimer);
    this.retryTimer = null;
    this.silenceTimer = null;
  }

  private touch(): void {
    this.lastActivity = Date.now();
    if (this.silenceTimer !== null) clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => this.abort?.abort(), SILENCE_LIMIT_MS);
  }

  private fail(error: ApiError): void {
    if (this.stopped) return;
    const { onError } = this.options;
    this.close();
    onError?.(error);
  }

  private scheduleRetry(): void {
    if (this.stopped) return;
    this.clearTimers();
    this.setState('waiting');
    const delay = Math.min(MAX_RETRY_MS, MIN_RETRY_MS * 2 ** this.attempts) * (0.75 + Math.random() * 0.5);
    this.attempts++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, delay);
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    this.setState('connecting');
    const abort = new AbortController();
    this.abort = abort;
    this.touch();
    let response: Response;
    try {
      response = await this.fetchImpl(this.url(this.lastSeq), {
        // `Last-Event-ID` is what a browser's own event-stream reconnect sends; the server prefers it.
        headers: { ...this.headers, Accept: 'text/event-stream', 'Last-Event-ID': String(this.lastSeq) },
        cache: 'no-store',
        signal: abort.signal,
      });
    } catch {
      if (this.abort === abort) this.scheduleRetry();
      return;
    }
    if (this.stopped || this.abort !== abort) {
      abort.abort();
      return;
    }
    if (!response.ok || !response.body) {
      // Gone or refused: retrying cannot help. Anything else (a proxy error, a restart) may pass.
      if (response.status === 404 || response.status === 403 || response.status === 400 || response.status === 410) {
        this.fail(await errorFromResponse(response));
      } else {
        this.scheduleRetry();
      }
      return;
    }
    this.setState('open');

    const parse = createEventStreamParser((record) => {
      let event: AgentEvent;
      try {
        event = JSON.parse(record.data) as AgentEvent;
      } catch {
        return;
      }
      if (typeof event.seq !== 'number') return;
      if (event.seq <= this.lastSeq) {
        // A block's full text is logged when the block closes, numbered as its last delta, so it
        // can follow events that came while the block was open. It is passed on, and the reducer
        // applies it to its block; anything else at or below the mark was delivered already.
        if (event.type !== 'block.delta' || !event.full) return;
      } else {
        this.lastSeq = event.seq;
      }
      // A received event is proof the connection works: the next interruption retries quickly again.
      this.attempts = 0;
      if (!this.stopped) this.options.onEvent(event);
    });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        this.touch();
        parse(decoder.decode(value, { stream: true }));
        if (this.stopped) break;
      }
    } catch {
      // Dropped or aborted: reconnect below.
    }
    if (this.abort === abort) this.scheduleRetry();
  }
}

/** The agent's HTTP API. One instance per page; it shares the tab's client id with `ServerApi`. */
export class AgentApi {
  /** Identifies this tab to the server (the same id `ServerApi` uses). */
  readonly clientId: string;
  private readonly base: string;
  private readonly fetchImpl: FetchLike;

  /**
   * @param base Origin of the server (`''` for same origin, which is the normal case).
   * @param clientId The tab's id: pass `getServerApi().clientId`.
   */
  constructor(base: string, clientId: string, options: { fetch?: FetchLike } = {}) {
    this.base = base.replace(/\/$/, '');
    this.clientId = clientId;
    // Bound late, so tests can replace the global.
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
  }

  // ------------------------------------------------------------ status

  status(): Promise<AgentStatus> {
    return this.json('GET', '/status');
  }

  /** Checks the key and the model against the provider; spends no tokens. */
  verify(): Promise<VerifyResult> {
    return this.json('POST', '/status/verify');
  }

  settings(): Promise<AgentSettings> {
    return this.json('GET', '/settings');
  }

  updateSettings(patch: AgentSettingsPatch): Promise<AgentSettings> {
    return this.json('PUT', '/settings', patch);
  }

  /**
   * What an agent of the owner's own (Claude Code and other MCP clients) needs to connect: the
   * address, the token and whether it may write. The token is shown only here.
   */
  mcp(): Promise<McpInfo> {
    return this.json('GET', '/mcp');
  }

  /** Replace the MCP token. Every client set up with the old one stops working at once. */
  rotateMcpToken(): Promise<McpInfo> {
    return this.json('POST', '/mcp/token');
  }

  // ---------------------------------------------------------- sessions

  /** Newest first. Sessions with `kind: 'external'` record what an outside agent changed over MCP. */
  async sessions(): Promise<SessionSummary[]> {
    return (await this.json<{ sessions: SessionSummary[] }>('GET', '/sessions')).sessions;
  }

  async createSession(options: SessionOptions = {}): Promise<SessionDetail> {
    return (await this.json<{ session: SessionDetail }>('POST', '/sessions', options)).session;
  }

  /** The session, its turns and the changes waiting for a decision. Message text comes from the event stream. */
  session(id: string): Promise<SessionState> {
    return this.json('GET', `/sessions/${encodeURIComponent(id)}`);
  }

  async updateSession(id: string, patch: SessionOptions & { title?: string }): Promise<SessionDetail> {
    return (await this.json<{ session: SessionDetail }>('PATCH', `/sessions/${encodeURIComponent(id)}`, patch)).session;
  }

  async deleteSession(id: string): Promise<void> {
    await this.json('DELETE', `/sessions/${encodeURIComponent(id)}`);
  }

  // -------------------------------------------------------------- turns

  /** Start a turn. Resolves as soon as the server accepted it; the turn itself arrives as events. */
  sendTurn(sessionId: string, request: TurnRequest): Promise<{ turnId: string; seq: number }> {
    return this.json('POST', `/sessions/${encodeURIComponent(sessionId)}/turns`, request);
  }

  async cancelTurn(sessionId: string, turnId: string): Promise<void> {
    await this.json('POST', `/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/cancel`);
  }

  /** Revert the file changes of a turn. Conflicting files are skipped unless `force`. */
  undoTurn(turnId: string, force = false): Promise<UndoResult> {
    return this.json('POST', `/turns/${encodeURIComponent(turnId)}/undo`, { force });
  }

  // ------------------------------------------------------------ changes

  /** A change with the full text of each file before and after, for a whole-file diff view. */
  change(id: string): Promise<ChangeContents> {
    return this.json('GET', `/changes/${encodeURIComponent(id)}`);
  }

  /** Approve or reject a pending change. Resolves after the write was attempted. */
  decide(id: string, decision: DecisionRequest): Promise<DecisionResult> {
    return this.json('POST', `/changes/${encodeURIComponent(id)}/decision`, decision);
  }

  /** Revert one applied change. */
  undoChange(id: string, force = false): Promise<UndoResult> {
    return this.json('POST', `/changes/${encodeURIComponent(id)}/undo`, { force });
  }

  // ------------------------------------------------------------ streams

  /** Follow a session's events. The stream reconnects by itself until `close()` is called. */
  events(sessionId: string, options: EventStreamOptions): AgentEventStream {
    const url = (after: number): string => `${this.base}/api/agent/sessions/${encodeURIComponent(sessionId)}/events?after=${after}`;
    return new AgentEventStream(url, { [CLIENT_HEADER]: this.clientId }, options, this.fetchImpl);
  }

  /**
   * Run a quick action. `onText` receives the text as it streams; the promise resolves with the
   * final event (`done`, or `error` with a code). Abort `signal` to stop the model request.
   * Not resumable and not stored.
   */
  async quick(
    request: QuickRequest,
    options: { onText(text: string): void; signal?: AbortSignal },
  ): Promise<Extract<QuickEvent, { type: 'done' | 'error' }>> {
    const response = await this.send('POST', '/quick', request, options.signal);
    if (!response.body) throw new ApiError('EIO', 'empty response', response.status);
    const outcome: { final: Extract<QuickEvent, { type: 'done' | 'error' }> | null } = { final: null };
    const parse = createEventStreamParser((record) => {
      let event: QuickEvent;
      try {
        event = JSON.parse(record.data) as QuickEvent;
      } catch {
        return;
      }
      if (event.type === 'text') options.onText(event.text);
      else outcome.final = event;
    });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parse(decoder.decode(value, { stream: true }));
      }
    } catch (error) {
      if (options.signal?.aborted) return { type: 'error', code: 'cancelled', message: 'Stopped.' };
      throw new ApiError('EOFFLINE', `connection lost: ${(error as Error).message}`, 0);
    }
    return outcome.final ?? { type: 'error', code: 'stream_failed', message: 'The response ended early.' };
  }

  // ---------------------------------------------------------- transport

  private async json<T>(method: string, route: string, body?: unknown): Promise<T> {
    return (await (await this.send(method, route, body)).json()) as T;
  }

  private async send(method: string, route: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.base}/api/agent${route}`, {
        method,
        headers: { [CLIENT_HEADER]: this.clientId, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        cache: 'no-store',
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      throw new ApiError('EOFFLINE', `server unreachable: ${(error as Error).message}`, 0);
    }
    if (response.ok) return response;
    throw await errorFromResponse(response);
  }
}
