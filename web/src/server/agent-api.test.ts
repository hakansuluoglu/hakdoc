// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { AgentApi, agentErrorCode, createEventStreamParser, type AgentEvent, type StreamState } from './agent-api';

afterEach(() => {
  vi.useRealTimers();
});

interface Call {
  url: string;
  init: RequestInit;
}

/** An event-stream response whose body the test feeds by hand. */
function openStream(signal?: AbortSignal | null): { response: Response; send(text: string): void; end(): void } {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  signal?.addEventListener('abort', () => {
    try {
      controller.error(new Error('aborted'));
    } catch {
      // Already closed.
    }
  });
  return {
    response: new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    send: (text) => {
      try {
        controller.enqueue(encoder.encode(text));
      } catch {
        // The reader went away (the stream was closed or aborted): nothing to feed.
      }
    },
    end: () => controller.close(),
  };
}

function frame(event: Partial<AgentEvent> & { seq: number; type: string }): string {
  return `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify({ ts: 1, turnId: 't_1', ...event })}\n\n`;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const tick = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('createEventStreamParser', () => {
  it('reassembles records however the bytes are split', () => {
    const text = ': connected\n\nid: 1\nevent: turn.started\ndata: {"seq":1}\n\n: ping\n\nid: 2\r\nevent: block.delta\r\ndata: {"seq":2,\r\ndata: "text":"a\\nb"}\r\n\r\ndata: tail without id\n\n';
    const whole: unknown[] = [];
    createEventStreamParser((record) => whole.push(record))(text);
    expect(whole).toEqual([
      { id: '1', event: 'turn.started', data: '{"seq":1}' },
      { id: '2', event: 'block.delta', data: '{"seq":2,\n"text":"a\\nb"}' },
      { data: 'tail without id' },
    ]);
    for (const size of [1, 2, 3, 7, 13]) {
      const pieces: unknown[] = [];
      const parse = createEventStreamParser((record) => pieces.push(record));
      for (let at = 0; at < text.length; at += size) parse(text.slice(at, at + size));
      expect(pieces, `chunks of ${size}`).toEqual(whole);
    }
  });

  it('does not deliver a record before its closing blank line', () => {
    const records: unknown[] = [];
    const parse = createEventStreamParser((record) => records.push(record));
    parse('id: 5\ndata: {"seq":5}\n');
    expect(records).toEqual([]);
    parse('\n');
    expect(records).toHaveLength(1);
  });
});

describe('AgentEventStream', () => {
  function setup(responder: (call: Call, index: number) => Response | Promise<Response>) {
    const calls: Call[] = [];
    const api = new AgentApi('http://server', 'tab-7', {
      fetch: (async (input: unknown, init?: RequestInit) => {
        const call = { url: String(input), init: init ?? {} };
        calls.push(call);
        return responder(call, calls.length - 1);
      }) as typeof fetch,
    });
    const events: AgentEvent[] = [];
    const states: StreamState[] = [];
    const errors: ApiError[] = [];
    const open = (after?: number) =>
      api.events('s_abc', { ...(after === undefined ? {} : { after }), onEvent: (event) => events.push(event), onState: (state) => states.push(state), onError: (error) => errors.push(error) });
    return { api, calls, events, states, errors, open };
  }

  it('asks for everything after the last event it has, with the tab id, and skips what it already delivered', async () => {
    const streams: Array<ReturnType<typeof openStream>> = [];
    const s = setup((call) => {
      const stream = openStream(call.init.signal);
      streams.push(stream);
      return stream.response;
    });
    const stream = s.open(41);
    await tick();
    expect(s.calls[0]!.url).toBe('http://server/api/agent/sessions/s_abc/events?after=41');
    const headers = new Headers(s.calls[0]!.init.headers);
    expect(headers.get('x-hakdoc-client')).toBe('tab-7');
    expect(headers.get('last-event-id')).toBe('41');
    expect(s.calls[0]!.init.method).toBeUndefined();

    streams[0]!.send(frame({ seq: 42, type: 'block.start' }) + frame({ seq: 43, type: 'block.stop' }));
    await tick();
    expect(s.events.map((event) => event.seq)).toEqual([42, 43]);
    expect(stream.lastSeq).toBe(43);
    expect(stream.state).toBe('open');

    // The connection ends; the next request resumes after 43 and a repeated event is dropped.
    streams[0]!.end();
    await vi.waitFor(() => expect(s.calls).toHaveLength(2), { timeout: 3000 });
    expect(s.calls[1]!.url).toContain('after=43');
    expect(new Headers(s.calls[1]!.init.headers).get('last-event-id')).toBe('43');
    streams[1]!.send(frame({ seq: 43, type: 'block.stop' }) + frame({ seq: 44, type: 'turn.finished' }) + 'data: not json\n\n');
    await tick();
    expect(s.events.map((event) => event.seq)).toEqual([42, 43, 44]);
    expect(s.states).toEqual(['connecting', 'open', 'waiting', 'connecting', 'open']);

    stream.close();
    streams[1]!.send(frame({ seq: 45, type: 'turn.started' }));
    await tick();
    expect(s.events).toHaveLength(3);
    expect(stream.state).toBe('closed');
    expect(s.calls[1]!.init.signal?.aborted).toBe(true);
  });

  it("passes on a block's full text that the log holds after later events, without moving its mark", async () => {
    const streams: Array<ReturnType<typeof openStream>> = [];
    const s = setup((call) => {
      const stream = openStream(call.init.signal);
      streams.push(stream);
      return stream.response;
    });
    const stream = s.open();
    await tick();
    streams[0]!.send(
      frame({ seq: 10, type: 'block.start' }) +
        frame({ seq: 21, type: 'tool.started' }) +
        frame({ seq: 20, type: 'block.delta', full: true, text: 'Let me check.' }) +
        frame({ seq: 20, type: 'block.delta', text: 'a delta is not repeated' }) +
        frame({ seq: 22, type: 'block.stop' }),
    );
    await tick();
    expect(s.events.map((event) => event.seq)).toEqual([10, 21, 20, 22]);
    expect(stream.lastSeq).toBe(22);
    stream.close();
  });

  it('keeps retrying through network errors and gateway errors, and gives up when the session is gone', async () => {
    const stream = openStream();
    const s = setup((_call, index) => {
      if (index === 0) throw new TypeError('network down');
      if (index === 1) return new Response('<html>bad gateway</html>', { status: 502 });
      if (index === 2) return stream.response;
      return jsonResponse(404, { error: { code: 'ENOENT', message: 'no such session' } });
    });
    const opened = s.open();
    await vi.waitFor(() => expect(s.calls).toHaveLength(3), { timeout: 5000 });
    stream.send(frame({ seq: 1, type: 'turn.started' }));
    await tick();
    expect(s.events).toHaveLength(1);
    expect(s.errors).toEqual([]);

    stream.end();
    await vi.waitFor(() => expect(s.errors).toHaveLength(1), { timeout: 5000 });
    expect(s.errors[0]).toMatchObject({ code: 'ENOENT', status: 404 });
    expect(opened.state).toBe('closed');
    const calls = s.calls.length;
    await tick(700);
    expect(s.calls).toHaveLength(calls);
  });

  it('treats a silent connection as dead, and nudge() reconnects at once', async () => {
    vi.useFakeTimers();
    const streams: Array<ReturnType<typeof openStream>> = [];
    const s = setup((call) => {
      const stream = openStream(call.init.signal);
      streams.push(stream);
      return stream.response;
    });
    const stream = s.open();
    await vi.advanceTimersByTimeAsync(10);
    expect(stream.state).toBe('open');
    // Pings keep it alive ...
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(15_000);
      streams[0]!.send(': ping\n\n');
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(s.calls).toHaveLength(1);
    // ... and 45 seconds of nothing do not.
    await vi.advanceTimersByTimeAsync(46_000);
    expect(s.calls[0]!.init.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(s.calls).toHaveLength(2);
    expect(stream.state).toBe('open');

    // The page comes back from the background after a while without data: check now instead of waiting.
    await vi.advanceTimersByTimeAsync(20_000);
    stream.nudge();
    await vi.advanceTimersByTimeAsync(10);
    expect(s.calls[1]!.init.signal?.aborted).toBe(true);
    expect(stream.state).toBe('waiting');
    stream.nudge();
    await vi.advanceTimersByTimeAsync(10);
    expect(s.calls).toHaveLength(3);
    stream.close();
  });
});

describe('AgentApi requests', () => {
  it('sends JSON with the tab id and maps error bodies to ApiError', async () => {
    const calls: Call[] = [];
    const replies: Response[] = [
      jsonResponse(200, { session: { id: 's_1' } }),
      jsonResponse(202, { turnId: 't_1', seq: 3 }),
      jsonResponse(200, { status: 'applied' }),
      jsonResponse(200, { restored: [], conflicts: [] }),
      jsonResponse(200, { ok: true }),
      jsonResponse(503, { error: { code: 'EAGENT_NO_KEY', message: 'no API key is configured on the server' } }),
      new Response('gateway timeout', { status: 504 }),
    ];
    const api = new AgentApi('http://server/', 'tab-7', {
      fetch: (async (input: unknown, init?: RequestInit) => {
        calls.push({ url: String(input), init: init ?? {} });
        return replies.shift()!;
      }) as typeof fetch,
    });
    await api.createSession({ model: 'claude-sonnet-5-6' });
    expect(await api.sendTurn('s_1', { text: 'hi', context: { activeFile: 'A.md' } })).toEqual({ turnId: 't_1', seq: 3 });
    await api.decide('c_1', { decision: 'approve', applyToTurn: true });
    await api.undoTurn('t_1', true);
    await api.cancelTurn('s_1', 't_1');

    expect(calls.map((call) => `${call.init.method} ${call.url}`)).toEqual([
      'POST http://server/api/agent/sessions',
      'POST http://server/api/agent/sessions/s_1/turns',
      'POST http://server/api/agent/changes/c_1/decision',
      'POST http://server/api/agent/turns/t_1/undo',
      'POST http://server/api/agent/sessions/s_1/turns/t_1/cancel',
    ]);
    for (const call of calls) expect(new Headers(call.init.headers).get('x-hakdoc-client')).toBe('tab-7');
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ text: 'hi', context: { activeFile: 'A.md' } });
    expect(JSON.parse(String(calls[2]!.init.body))).toEqual({ decision: 'approve', applyToTurn: true });
    expect(JSON.parse(String(calls[3]!.init.body))).toEqual({ force: true });
    expect(calls[4]!.init.body).toBeUndefined();

    const noKey = await api.status().catch((error: unknown) => error);
    expect(noKey).toBeInstanceOf(ApiError);
    expect(agentErrorCode(noKey)).toBe('EAGENT_NO_KEY');
    expect((noKey as ApiError).message).toBe('no API key is configured on the server');
    const gateway = await api.status().catch((error: unknown) => error);
    expect(gateway).toMatchObject({ code: 'EIO', status: 504, message: 'HTTP 504' });
  });
});
