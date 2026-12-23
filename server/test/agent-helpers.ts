import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentEvent, VerifyResult } from '../../shared/agent/protocol.ts';
import {
  BackendError,
  type BackendErrorKind,
  type ModelBackend,
  type ModelMessage,
  type ModelStreamEvent,
  type ModelTextRequest,
  type ModelTurnRequest,
} from '../agent/backend.ts';
import { SecretValue, type AgentRuntimeOptions } from '../agent/config.ts';
import type { ServerConfig } from '../config.ts';
import { startTestServer, type ApiResponse, type TestServer } from './helpers.ts';

/** Looks like a key and is unique enough to grep for; it never reaches any network. */
export const FAKE_KEY = 'sk-ant-test-FAKEKEY-do-not-leak-7f3a9c';

export interface ScriptedCall {
  id?: string;
  name: string;
  input: unknown;
}

export type ScriptStep =
  | {
      thinking?: string;
      text?: string;
      tools?: ScriptedCall[];
      /** Default: `tool_use` when there are tools, otherwise `end_turn`. */
      stop?: string;
      refusalCategory?: string;
      inputTokens?: number;
      outputTokens?: number;
      /** The response does not complete until this resolves (or the request is aborted). */
      hold?: Promise<void>;
      /** Pause in the middle of the text block (after about half of it) until this resolves. */
      pauseInText?: Promise<void>;
      /** Called when the pause in the text block begins. */
      onPause?: () => void;
      /** Fail after streaming the blocks, as a dropped connection would. */
      failAfterBlocks?: BackendErrorKind;
    }
  | { fail: BackendErrorKind; status?: number };

function abortable(signal: AbortSignal, hold: Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(new BackendError('cancelled'));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    void hold.then(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
}

/** A model backend that plays a script instead of calling an API. Records every request it gets. */
export class ScriptedBackend implements ModelBackend {
  readonly requests: ModelTurnRequest[] = [];
  readonly textRequests: ModelTextRequest[] = [];
  readonly steps: Array<ScriptStep | ((request: ModelTurnRequest) => ScriptStep)> = [];
  aborted = 0;
  verifyResult: VerifyResult = { ok: true };
  quickText: string[] = ['Hello', ' world'];
  quickHold: Promise<void> | null = null;
  private counter = 0;

  script(...steps: Array<ScriptStep | ((request: ModelTurnRequest) => ScriptStep)>): this {
    this.steps.push(...steps);
    return this;
  }

  async streamTurn(request: ModelTurnRequest, signal: AbortSignal, onEvent: (event: ModelStreamEvent) => void): Promise<ModelMessage> {
    // A snapshot: the loop keeps appending to the same `messages` array.
    this.requests.push(structuredClone(request));
    const next = this.steps.shift() ?? { text: 'Done.' };
    const step = typeof next === 'function' ? next(request) : next;
    signal.addEventListener('abort', () => this.aborted++, { once: true });
    if (signal.aborted) throw new BackendError('cancelled');
    if ('fail' in step) throw new BackendError(step.fail, step.status);

    const content: unknown[] = [];
    let index = 0;
    const streamText = async (kind: 'text' | 'thinking', text: string, pause?: Promise<void>): Promise<void> => {
      onEvent({ type: 'block_start', index, kind });
      // In pieces, the way the API delivers it.
      const half = Math.floor(text.length / 14) * 7;
      for (let at = 0; at < text.length; at += 7) {
        if (pause && at === half) {
          step.onPause?.();
          await abortable(signal, pause);
        }
        onEvent({ type: 'delta', index, text: text.slice(at, at + 7) });
      }
      onEvent({ type: 'block_stop', index });
      index++;
    };
    if (step.thinking !== undefined) {
      await streamText('thinking', step.thinking);
      content.push({ type: 'thinking', thinking: step.thinking, signature: `sig-${++this.counter}` });
    }
    if (step.text !== undefined) {
      await streamText('text', step.text, step.pauseInText);
      content.push({ type: 'text', text: step.text });
    }
    for (const call of step.tools ?? []) {
      const id = call.id ?? `toolu_${++this.counter}`;
      onEvent({ type: 'tool_start', index: index++, id, name: call.name });
      content.push({ type: 'tool_use', id, name: call.name, input: call.input });
    }
    if (step.hold) await abortable(signal, step.hold);
    if (step.failAfterBlocks) throw new BackendError(step.failAfterBlocks);
    return {
      content,
      stopReason: step.stop ?? (step.tools?.length ? 'tool_use' : 'end_turn'),
      ...(step.refusalCategory ? { refusalCategory: step.refusalCategory } : {}),
      usage: { inputTokens: step.inputTokens ?? 100, outputTokens: step.outputTokens ?? 10, cacheReadTokens: 0, cacheWriteTokens: 0 },
    };
  }

  async streamText(request: ModelTextRequest, signal: AbortSignal, onText: (text: string) => void): Promise<{ stopReason: string | null }> {
    this.textRequests.push(structuredClone(request));
    signal.addEventListener('abort', () => this.aborted++, { once: true });
    for (const piece of this.quickText) onText(piece);
    if (this.quickHold) await abortable(signal, this.quickHold);
    return { stopReason: 'end_turn' };
  }

  async verify(): Promise<VerifyResult> {
    return this.verifyResult;
  }
}

export interface AgentTestServer extends TestServer {
  backend: ScriptedBackend;
  dataDir: string;
  /** JSON call under `/api/agent`. */
  agent(method: string, route: string, body?: unknown): Promise<ApiResponse>;
  /** Create a session and return its id. */
  session(options?: Record<string, unknown>): Promise<string>;
  /** Start a turn; resolves with its id once the server accepted it. */
  turn(sessionId: string, text: string, extra?: Record<string, unknown>): Promise<{ turnId: string; seq: number }>;
  /** Read the session's event stream until `until` matches (or the stream ends). */
  events(sessionId: string, options?: StreamOptions): Promise<AgentEvent[]>;
  /** As `events`, for a reader that must be connected before something happens: `ready` says when it is. */
  stream(sessionId: string, options?: StreamOptions): { ready: Promise<void>; done: Promise<AgentEvent[]> };
  /** The stream up to and including the turn's `turn.finished`. */
  finished(sessionId: string, turnId: string, after?: number): Promise<AgentEvent[]>;
  /** Stop the server and keep its vault and data folders, as a restart would. */
  shutdown(): Promise<void>;
  write(vaultPath: string, content: string): Promise<void>;
  read(vaultPath: string): Promise<string>;
  exists(vaultPath: string): Promise<boolean>;
}

export interface StreamOptions {
  after?: number;
  lastEventId?: number;
  until?: (event: AgentEvent, all: AgentEvent[]) => boolean;
}

export interface AgentTestOptions {
  /** `false`: no key in the "environment". */
  key?: boolean;
  dataDir?: string;
  backend?: ScriptedBackend;
  agent?: Partial<AgentRuntimeOptions>;
  server?: Partial<ServerConfig>;
}

/** Parse a `text/event-stream` body into `{ id, event, data }` records as they arrive. */
export async function* sseRecords(body: ReadableStream<Uint8Array>): AsyncGenerator<{ id?: string; event?: string; data: string }> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
      const record = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const out: { id?: string; event?: string; data: string } = { data: '' };
      for (const line of record.split('\n')) {
        if (line.startsWith('id: ')) out.id = line.slice(4);
        else if (line.startsWith('event: ')) out.event = line.slice(7);
        else if (line.startsWith('data: ')) out.data += line.slice(6);
      }
      if (out.data !== '') yield out;
    }
  }
}

export async function startAgentServer(options: AgentTestOptions = {}): Promise<AgentTestServer> {
  const backend = options.backend ?? new ScriptedBackend();
  const dataDir = options.dataDir ?? (await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-agent-data-'))));
  const t = await startTestServer({
    dataDir,
    agent: {
      ...(options.key === false ? {} : { apiKey: new SecretValue(FAKE_KEY) }),
      createBackend: () => backend,
      ...options.agent,
    },
    ...options.server,
  });
  const agent = (method: string, route: string, body?: unknown): Promise<ApiResponse> => t.call(method, `/api/agent${route}`, body);

  const read = async (sessionId: string, { after = 0, lastEventId, until }: StreamOptions, connected: () => void): Promise<AgentEvent[]> => {
    const abort = new AbortController();
    const response = await fetch(`${t.base}/api/agent/sessions/${sessionId}/events?after=${after}`, {
      signal: abort.signal,
      headers: lastEventId === undefined ? {} : { 'last-event-id': String(lastEventId) },
    });
    if (!response.ok || !response.body) throw new Error(`event stream failed: ${response.status}`);
    // The server subscribes in the same step in which it sends the headers.
    connected();
    const all: AgentEvent[] = [];
    try {
      for await (const record of sseRecords(response.body)) {
        const event = JSON.parse(record.data) as AgentEvent;
        if (record.id !== String(event.seq) || record.event !== event.type) throw new Error('SSE framing does not match the event');
        all.push(event);
        if (until?.(event, all)) {
          // Abort before leaving the loop, as a browser closing the stream does: the connection drops at once.
          abort.abort();
          break;
        }
      }
    } catch (error) {
      if (!abort.signal.aborted) throw error;
    } finally {
      abort.abort();
    }
    return all;
  };
  const shutdown = async (): Promise<void> => {
    // The test client (undici) opens a spare connection after an aborted stream and keeps it for
    // seconds; without this every test would wait for it in `server.close`.
    // The agent is closed first, by itself: it ends running turns and then its event streams, and
    // the sweep below must not cut a stream before its last event went out.
    await t.hakdoc.agent.close();
    const sweep = setInterval(() => t.hakdoc.server.closeAllConnections(), 10);
    try {
      await t.hakdoc.close();
    } finally {
      clearInterval(sweep);
    }
  };
  const events: AgentTestServer['events'] = (sessionId, options = {}) => read(sessionId, options, () => undefined);
  const stream: AgentTestServer['stream'] = (sessionId, options = {}) => {
    let connected!: () => void;
    const ready = new Promise<void>((resolve) => {
      connected = resolve;
    });
    return { ready, done: read(sessionId, options, connected) };
  };

  // When a test passes its own vault folder, that is the vault: the helpers below must use it too.
  const vaultDir = options.server?.vaultDir ?? t.vaultDir;
  return {
    ...t,
    vaultDir,
    backend,
    dataDir,
    agent,
    events,
    stream,
    shutdown,
    async stop() {
      await shutdown();
      await fs.rm(vaultDir, { recursive: true, force: true });
    },
    async session(sessionOptions = {}) {
      const response = await agent('POST', '/sessions', sessionOptions);
      if (response.status !== 200) throw new Error(`could not create a session: ${response.status} ${await response.text()}`);
      return (await response.json()).session.id as string;
    },
    async turn(sessionId, text, extra = {}) {
      const response = await agent('POST', `/sessions/${sessionId}/turns`, { text, ...extra });
      if (response.status !== 202) throw new Error(`turn was not accepted: ${response.status} ${await response.text()}`);
      return response.json();
    },
    finished: (sessionId, turnId, after = 0) =>
      events(sessionId, { after, until: (event) => event.type === 'turn.finished' && event.turnId === turnId }),
    async write(vaultPath, content) {
      const absolute = path.join(vaultDir, ...vaultPath.split('/'));
      await fs.mkdir(path.dirname(absolute), { recursive: true });
      await fs.writeFile(absolute, content);
    },
    read: (vaultPath) => fs.readFile(path.join(vaultDir, ...vaultPath.split('/')), 'utf8'),
    exists: (vaultPath) =>
      fs.stat(path.join(vaultDir, ...vaultPath.split('/'))).then(
        () => true,
        () => false,
      ),
  };
}

/** The reduction the panel applies to an event log: block texts by id, in the order blocks opened. */
export function reduceBlocks(events: readonly AgentEvent[]): Array<{ blockId: string; kind: string; text: string; closed: boolean }> {
  const blocks = new Map<string, { blockId: string; kind: string; text: string; closed: boolean }>();
  for (const event of events) {
    if (event.type === 'block.start') blocks.set(event.blockId, { blockId: event.blockId, kind: event.kind, text: '', closed: false });
    else if (event.type === 'block.delta') {
      const block = blocks.get(event.blockId);
      if (block) block.text = event.full ? event.text : block.text + event.text;
    } else if (event.type === 'block.stop') {
      const block = blocks.get(event.blockId);
      if (block) block.closed = true;
    } else if (event.type === 'turn.retrying') {
      for (const id of [...blocks.keys()]) if (id.startsWith(`${event.iteration}.`)) blocks.delete(id);
    }
  }
  return [...blocks.values()];
}

/** The `tool_result` blocks of the last user message of a recorded request. */
export function toolResults(request: ModelTurnRequest): Array<{ tool_use_id: string; content: string; is_error: boolean }> {
  const last = request.messages[request.messages.length - 1] as { role: string; content: unknown };
  return Array.isArray(last.content) ? (last.content as Array<{ type: string; tool_use_id: string; content: string; is_error: boolean }>).filter((block) => block.type === 'tool_result') : [];
}

export function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
