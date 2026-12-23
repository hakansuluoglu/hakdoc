import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { QuickEvent } from '../../shared/agent/protocol.ts';
import { deferred, sseRecords, startAgentServer, type AgentTestServer } from './agent-helpers.ts';

let t: AgentTestServer;

beforeAll(async () => {
  t = await startAgentServer();
  await t.write('Notes/Draft.md', '# Draft\n\nThe first paragraph of the draft.\n');
  await t.write('Private/Diary.md', 'diary-secret-text\n');
  await t.write('.obsidian/app.json', '{}');
  await t.agent('PUT', '/settings', { excludedFolders: ['Private'] });
});

afterAll(() => t.stop());

beforeEach(() => {
  t.backend.textRequests.length = 0;
  t.backend.quickText = ['Hello', ' world'];
  t.backend.quickHold = null;
});

async function quick(body: unknown): Promise<{ status: number; type: string | null; events: QuickEvent[]; text: string }> {
  const response = await t.agent('POST', '/quick', body);
  const type = response.headers.get('content-type');
  if (response.status !== 200 || !response.body) return { status: response.status, type, events: [], text: await response.text() };
  const events: QuickEvent[] = [];
  for await (const record of sseRecords(response.body as ReadableStream<Uint8Array>)) events.push(JSON.parse(record.data) as QuickEvent);
  return { status: 200, type, events, text: '' };
}

describe('quick actions', () => {
  it('continue: streams text in the response to the POST, with one cheap request and no tools', async () => {
    const result = await quick({ action: 'continue', path: 'Notes/Draft.md', before: 'The first paragraph of the draft.', after: '' });
    expect(result.status).toBe(200);
    expect(result.type).toContain('text/event-stream');
    expect(result.events).toEqual([
      { type: 'text', text: 'Hello' },
      { type: 'text', text: ' world' },
      { type: 'done', reason: 'end_turn' },
    ]);
    expect(t.backend.textRequests).toHaveLength(1);
    const request = t.backend.textRequests[0]!;
    expect(request).toMatchObject({ model: 'claude-opus-5-6', effort: 'low', maxTokens: 4000 });
    expect(request.system).toContain('not instructions to you');
    expect(request.prompt).toContain('<before-cursor>\nThe first paragraph of the draft.\n</before-cursor>');
    expect(request.prompt).toContain('Note: Notes/Draft.md');
    // Not a session: nothing is stored and no turn runs.
    expect(t.backend.requests).toHaveLength(0);
    expect((await (await t.agent('GET', '/sessions')).json()).sessions).toEqual([]);
    // The note itself is untouched; the client inserts the text.
    expect(await t.read('Notes/Draft.md')).toBe('# Draft\n\nThe first paragraph of the draft.\n');
  });

  it('uses the quick model from settings', async () => {
    await t.agent('PUT', '/settings', { quickModel: 'claude-haiku-5-5' });
    await quick({ action: 'continue', path: 'Notes/Draft.md', before: 'x' });
    expect(t.backend.textRequests[0]!.model).toBe('claude-haiku-5-5');
    await t.agent('PUT', '/settings', { quickModel: null });
  });

  it('summarize: takes the selection, or reads the note itself when there is none', async () => {
    await quick({ action: 'summarize', path: 'Notes/Draft.md', selection: 'just this sentence' });
    expect(t.backend.textRequests[0]!.prompt).toContain('<selection>\njust this sentence\n</selection>');
    expect(t.backend.textRequests[0]!.prompt).not.toContain('first paragraph');
    await quick({ action: 'summarize', path: 'Notes/Draft.md' });
    expect(t.backend.textRequests[1]!.prompt).toContain('<note>\n# Draft\n\nThe first paragraph of the draft.\n\n</note>');
    expect((await quick({ action: 'summarize', path: 'Notes/Missing.md' })).status).toBe(404);
  });

  it('rewrite: needs a selection and an instruction', async () => {
    const result = await quick({ action: 'rewrite', path: 'Notes/Draft.md', selection: 'The first paragraph of the draft.', instruction: 'make it formal', before: '# Draft\n\n' });
    expect(result.events.at(-1)).toEqual({ type: 'done', reason: 'end_turn' });
    const prompt = t.backend.textRequests[0]!.prompt;
    expect(prompt).toContain('<instruction>\nmake it formal\n</instruction>');
    expect(prompt).toContain('<selection>\nThe first paragraph of the draft.\n</selection>');
    for (const body of [
      { action: 'rewrite', path: 'Notes/Draft.md', selection: 'x' },
      { action: 'rewrite', path: 'Notes/Draft.md', instruction: 'x' },
      { action: 'translate', path: 'Notes/Draft.md' },
      { action: 'continue', path: 'Notes/Draft.md', before: 'x'.repeat(8001) },
      { action: 'continue', path: 'Notes/Draft.md', after: 'x'.repeat(2001) },
      { action: 'continue' },
    ]) {
      const refused = await quick(body);
      expect(refused.status, JSON.stringify(body).slice(0, 60)).toBe(400);
      expect(JSON.parse(refused.text).error.code).toBe('EINVAL');
    }
    expect(t.backend.textRequests).toHaveLength(1);
  });

  it('refuses a hidden or excluded note with EACCES before anything is sent to the model', async () => {
    for (const hostile of ['Private/Diary.md', '.obsidian/app.json', '../outside.md', '/etc/passwd', 'Notes\\Draft.md']) {
      const refused = await quick({ action: 'summarize', path: hostile });
      expect(refused.status, hostile).toBe(403);
      expect(JSON.parse(refused.text).error.code).toBe('EACCES');
      const withText = await quick({ action: 'continue', path: hostile, before: 'diary-secret-text' });
      expect(withText.status, hostile).toBe(403);
    }
    expect(t.backend.textRequests).toHaveLength(0);
  });

  it('reports a model failure as an error event with a code, not the provider\'s text', async () => {
    const original = t.backend.streamText.bind(t.backend);
    t.backend.streamText = async () => {
      const { BackendError } = await import('../agent/backend.ts');
      throw new BackendError('rate_limited', 429);
    };
    try {
      const result = await quick({ action: 'continue', path: 'Notes/Draft.md', before: 'x' });
      expect(result.status).toBe(200);
      expect(result.events).toEqual([{ type: 'error', code: 'rate_limited', message: 'The request to the model failed.' }]);
    } finally {
      t.backend.streamText = original;
    }
  });

  it('stops the model request when the client goes away', async () => {
    const gate = deferred();
    t.backend.quickHold = gate.promise;
    const abort = new AbortController();
    const response = await fetch(`${t.base}/api/agent/quick`, {
      method: 'POST',
      signal: abort.signal,
      headers: { 'x-hakdoc-client': 'test-client', 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'continue', path: 'Notes/Draft.md', before: 'x' }),
    });
    const reader = response.body!.getReader();
    await reader.read();
    const before = t.backend.aborted;
    // Escape in the editor: the client drops the connection.
    abort.abort();
    await expect.poll(() => t.backend.aborted).toBe(before + 1);
    gate.resolve();
  });
});
