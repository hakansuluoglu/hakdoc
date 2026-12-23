import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../../shared/agent/protocol.ts';
import { deferred, reduceBlocks, ScriptedBackend, startAgentServer, toolResults, type AgentTestServer } from './agent-helpers.ts';

const servers: AgentTestServer[] = [];
async function start(options: Parameters<typeof startAgentServer>[0] = {}): Promise<AgentTestServer> {
  const t = await startAgentServer(options);
  servers.push(t);
  return t;
}

afterEach(async () => {
  for (const t of servers.splice(0)) await t.stop();
});

const sessionFile = (t: AgentTestServer, id: string, suffix: string): string => path.join(t.dataDir, 'agent', 'sessions', `${id}.${suffix}`);

async function jsonLines<T>(file: string): Promise<T[]> {
  return (await fs.readFile(file, 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

/** Copy the data directory as it is right now: what a crash at this instant would leave behind. */
async function crashCopy(t: AgentTestServer): Promise<string> {
  await t.hakdoc.agent.service.store.flush();
  const copy = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-agent-crash-')));
  await fs.cp(t.dataDir, copy, { recursive: true });
  return copy;
}

describe('sessions', () => {
  it('creates, lists newest first, loads, renames and deletes', async () => {
    const t = await start();
    const first = await (await t.agent('POST', '/sessions', {})).json();
    expect(first.session).toMatchObject({ title: 'New chat', model: 'claude-opus-5-6', effort: 'medium', writeMode: 'ask', running: false, archived: false, lastSeq: 0 });
    expect(first.session.id).toMatch(/^s_[A-Za-z0-9_-]{12}$/);
    const second = await (await t.agent('POST', '/sessions', { model: 'claude-haiku-5-5', effort: 'low', writeMode: 'auto' })).json();
    expect(second.session).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low', writeMode: 'auto' });

    t.backend.script({ text: 'answer' });
    const { turnId } = await t.turn(first.session.id, '  Plan the   week ahead and list what is still open from the last one, please  ');
    const events = await t.finished(first.session.id, turnId);
    // The title follows the first message until the user renames the chat.
    expect(events.find((event) => event.type === 'session.updated')).toMatchObject({ title: 'Plan the week ahead and list what is still open from the las…' });

    const list = (await (await t.agent('GET', '/sessions')).json()).sessions;
    expect(list.map((session: { id: string }) => session.id)).toEqual([first.session.id, second.session.id]);

    const patched = await (await t.agent('PATCH', `/sessions/${first.session.id}`, { title: 'Weekly plan', model: 'claude-sonnet-5-6', effort: 'high', writeMode: 'auto' })).json();
    expect(patched.session).toMatchObject({ title: 'Weekly plan', model: 'claude-sonnet-5-6', effort: 'high', writeMode: 'auto' });
    const all = await t.events(first.session.id, { until: (event) => event.type === 'session.updated' && event.model !== undefined });
    expect(all.at(-1)).toMatchObject({ type: 'session.updated', title: 'Weekly plan', model: 'claude-sonnet-5-6', effort: 'high', writeMode: 'auto' });

    // The new model is used from the next turn on; the frozen parts stay.
    t.backend.script({ text: 'more' });
    const next = await t.turn(first.session.id, 'continue');
    await t.finished(first.session.id, next.turnId);
    expect(t.backend.requests[1]).toMatchObject({ model: 'claude-sonnet-5-6', effort: 'high' });
    expect(t.backend.requests[1]?.system).toBe(t.backend.requests[0]?.system);

    const loaded = await (await t.agent('GET', `/sessions/${first.session.id}`)).json();
    expect(loaded.session).toMatchObject({ id: first.session.id, title: 'Weekly plan' });
    expect(loaded.turns).toHaveLength(2);
    expect(loaded.turns[0]).toMatchObject({ id: turnId, reason: 'end_turn', changeIds: [] });
    expect(loaded.pendingChanges).toEqual([]);
    expect(JSON.stringify(loaded)).not.toContain('answer');

    for (const bad of [{ model: 'gpt-4' }, { effort: 'ultra' }, { title: '' }]) {
      expect((await t.agent('PATCH', `/sessions/${first.session.id}`, bad)).status).toBe(400);
    }
    expect((await t.agent('POST', '/sessions', { model: 'not-listed' })).status).toBe(400);

    expect(await (await t.agent('DELETE', `/sessions/${first.session.id}`)).json()).toEqual({ ok: true });
    expect((await t.agent('GET', `/sessions/${first.session.id}`)).status).toBe(404);
    expect((await t.agent('GET', `/sessions/${first.session.id}/events`)).status).toBe(404);
    const left = await fs.readdir(path.join(t.dataDir, 'agent', 'sessions'));
    expect(left.filter((name) => name.startsWith(first.session.id))).toEqual([]);
    expect((await t.agent('GET', '/sessions/..%2F..%2Fsettings')).status).toBe(404);
  });

  it('stores sessions as append-only JSON lines outside the vault', async () => {
    const t = await start();
    t.backend.script({ tools: [{ id: 'toolu_1', name: 'list_files', input: {} }] }, { text: 'two files' });
    const sessionId = await t.session();
    const { turnId } = await t.turn(sessionId, 'what is here?');
    await t.finished(sessionId, turnId);
    await t.hakdoc.agent.service.store.flush();

    const messages = await jsonLines<{ role: string }>(sessionFile(t, sessionId, 'messages.jsonl'));
    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    const events = await jsonLines<AgentEvent>(sessionFile(t, sessionId, 'events.jsonl'));
    const seqs = events.map((event) => event.seq);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    // The log keeps every event except the single deltas: one full-text delta per block instead.
    expect(events.filter((event) => event.type === 'block.delta').every((event) => 'full' in event && event.full === true)).toBe(true);

    const meta = JSON.parse(await fs.readFile(sessionFile(t, sessionId, 'json'), 'utf8'));
    expect(meta).toMatchObject({ id: sessionId, toolsVersion: 1, activeTurn: null });
    expect(meta.system).toContain('HakDoc');
    expect(meta.tools).toHaveLength(9);
    expect(meta.turns[0]).toMatchObject({ id: turnId, reason: 'end_turn' });
    // Nothing of the agent's state is in the vault.
    expect(await fs.readdir(t.vaultDir)).toEqual([]);
    expect(path.relative(t.vaultDir, t.dataDir).startsWith('..')).toBe(true);
  });
});

describe('event stream', () => {
  it('replays a finished session to the same transcript the live stream gave', async () => {
    const t = await start();
    t.backend.script(
      { thinking: 'Let me look at the folder first.', text: 'Looking.', tools: [{ name: 'list_files', input: {} }] },
      { text: 'There is nothing in the vault yet, so I cannot summarise anything.' },
    );
    const sessionId = await t.session();
    const { turnId } = await t.turn(sessionId, 'summarise my notes');
    const live = await t.finished(sessionId, turnId);
    const replay = await t.finished(sessionId, turnId);

    expect(reduceBlocks(replay)).toEqual(reduceBlocks(live));
    expect(reduceBlocks(replay).map((block) => block.text)).toEqual([
      'Let me look at the folder first.',
      'Looking.',
      'There is nothing in the vault yet, so I cannot summarise anything.',
    ]);
    // Live: many deltas, each with its own number. Replay: one full delta carrying the number of the block's last one.
    const liveDeltas = live.filter((event) => event.type === 'block.delta' && event.blockId === '2.0');
    const replayDeltas = replay.filter((event) => event.type === 'block.delta' && event.blockId === '2.0');
    // (On a busy machine the turn can be over before the first stream is attached; that stream is
    // then a replay as well, with its one full delta, and the comparison below still holds.)
    if (liveDeltas.length > 1) expect(liveDeltas.every((event) => !('full' in event && event.full === true))).toBe(true);
    expect(liveDeltas.length).toBeGreaterThan(0);
    expect(replayDeltas).toHaveLength(1);
    expect(replayDeltas[0]).toMatchObject({ full: true, seq: liveDeltas.at(-1)!.seq });
    const withoutDeltas = (events: AgentEvent[]): unknown[] => events.filter((event) => event.type !== 'block.delta');
    expect(withoutDeltas(replay)).toEqual(withoutDeltas(live));
  });

  it('resumes from a sequence number: after a closed block, in the middle of one, and while one is streaming', async () => {
    const t = await start();
    const gate = deferred();
    t.backend.script({ thinking: 'A first thought that is long enough to arrive in pieces.', text: 'An answer that also arrives in several pieces.', hold: gate.promise });
    const sessionId = await t.session();
    // Connected before the turn starts, so this reader sees the single deltas as they are sent.
    const reader = t.stream(sessionId, { until: (event) => event.type === 'block.stop' && event.blockId === '1.1' });
    await reader.ready;
    const { turnId } = await t.turn(sessionId, 'go');
    // The model has streamed both blocks; the response is not complete yet.
    const head = await reader.done;
    const deltas = head.filter((event) => event.type === 'block.delta');
    const midThinking = deltas.filter((event) => event.blockId === '1.0')[2]!;
    const midText = deltas.filter((event) => event.blockId === '1.1')[1]!;

    gate.resolve();
    const tail = await t.finished(sessionId, turnId, midThinking.seq);
    // A client that saw the first three thinking deltas gets the whole block text once, then the rest.
    expect(tail[0]).toMatchObject({ type: 'block.delta', blockId: '1.0', full: true, text: 'A first thought that is long enough to arrive in pieces.' });
    expect(tail.every((event) => event.seq > midThinking.seq)).toBe(true);
    const seen = head.filter((event) => event.seq <= midThinking.seq);
    expect(reduceBlocks([...seen, ...tail]).map((block) => block.text)).toEqual([
      'A first thought that is long enough to arrive in pieces.',
      'An answer that also arrives in several pieces.',
    ]);

    // Last-Event-ID wins over ?after=.
    const viaHeader = await t.events(sessionId, { after: 0, lastEventId: midText.seq, until: (event) => event.type === 'turn.finished' });
    expect(viaHeader[0]).toMatchObject({ type: 'block.delta', blockId: '1.1', full: true });
    expect(viaHeader.some((event) => event.type === 'turn.started')).toBe(false);

    // Nothing new: an up-to-date client gets nothing replayed.
    const last = tail.at(-1)!.seq;
    t.backend.script({ text: 'second answer' });
    const next = await t.turn(sessionId, 'again');
    const fresh = await t.finished(sessionId, next.turnId, last);
    expect(fresh[0]).toMatchObject({ type: 'turn.started', turnId: next.turnId });
  });

  it('brings a client that connects during a streaming block up to date with one full delta', async () => {
    const t = await start();
    const gate = deferred();
    const paused = deferred();
    t.backend.script({ text: 'The first half, and the second half.', pauseInText: gate.promise, onPause: paused.resolve });
    const sessionId = await t.session();
    const { turnId } = await t.turn(sessionId, 'go');
    await paused.promise;

    // Connect now, in the middle of the block: the text so far arrives in one piece.
    const collecting = t.stream(sessionId, { until: (event) => event.type === 'turn.finished' && event.turnId === turnId });
    await collecting.ready;
    const firstDelta = await t.events(sessionId, { until: (event) => event.type === 'block.delta' });
    expect(firstDelta.at(-1)).toMatchObject({ type: 'block.delta', blockId: '1.0', full: true, text: 'The first half' });
    gate.resolve();
    const events = await collecting.done;
    expect(reduceBlocks(events)).toEqual([{ blockId: '1.0', kind: 'text', text: 'The first half, and the second half.', closed: true }]);
    const deltas = events.filter((event) => event.type === 'block.delta');
    expect(deltas[0]).toMatchObject({ full: true, text: 'The first half' });
    expect(deltas.slice(1).every((event) => !('full' in event && event.full))).toBe(true);
    expect(deltas.length).toBeGreaterThan(2);
  });

  it('fans the same events out to every connected client', async () => {
    const t = await start();
    const gate = deferred();
    t.backend.script({ text: 'shared answer', hold: gate.promise });
    const sessionId = await t.session();
    const { turnId } = await t.turn(sessionId, 'go');
    const one = t.finished(sessionId, turnId);
    const two = t.finished(sessionId, turnId);
    await t.events(sessionId, { until: (event) => event.type === 'block.stop' });
    gate.resolve();
    const [a, b] = await Promise.all([one, two]);
    expect(reduceBlocks(a)).toEqual(reduceBlocks(b));
    expect(a.at(-1)).toEqual(b.at(-1));
  });
});

describe('restart recovery', () => {
  it('reports a turn that was running when the server died as interrupted, and keeps the history valid', async () => {
    const t = await start();
    t.backend.script({
      thinking: 'I will write the note.',
      text: 'Writing it now.',
      tools: [
        { id: 'toolu_w', name: 'write_note', input: { path: 'Crash.md', content: 'half done' } },
        { id: 'toolu_r', name: 'list_files', input: {} },
      ],
    });
    const sessionId = await t.session();
    const { turnId } = await t.turn(sessionId, 'write a note');
    // Ask mode: the write is waiting for the user when the "crash" happens.
    const before = await t.events(sessionId, { until: (event) => event.type === 'change.proposed' });
    const pendingId = (before.at(-1) as { change: { id: string } }).change.id;
    const lastSeenSeq = before.at(-1)!.seq;
    const copy = await crashCopy(t);

    const backend = new ScriptedBackend();
    const restarted = await start({ dataDir: copy, backend });
    const detail = await (await restarted.agent('GET', `/sessions/${sessionId}`)).json();
    expect(detail.session.running).toBe(false);
    expect(detail.turns).toHaveLength(1);
    expect(detail.turns[0]).toMatchObject({ id: turnId, reason: 'error', detail: 'server_restarted', changeIds: [pendingId] });
    expect(detail.pendingChanges).toEqual([]);

    const events = await restarted.events(sessionId, { until: (event) => event.type === 'turn.finished' });
    expect(events.at(-1)).toMatchObject({ type: 'turn.finished', turnId, reason: 'error', detail: 'server_restarted', undoable: false });
    expect(events.find((event) => event.type === 'change.failed')).toMatchObject({ changeId: pendingId, status: 'failed', error: 'server_restarted' });
    // What the client saw before the crash is still there, and nothing new reuses a number it may have seen.
    expect(events.slice(0, before.length).filter((event) => event.type !== 'block.delta')).toEqual(before.filter((event) => event.type !== 'block.delta'));
    expect(events.filter((event) => event.seq > lastSeenSeq).every((event) => event.type === 'change.failed' || event.type === 'turn.finished')).toBe(true);
    expect(events.at(-1)!.seq).toBeGreaterThan(lastSeenSeq);

    const change = await (await restarted.agent('GET', `/changes/${pendingId}`)).json();
    expect(change.change.status).toBe('failed');
    const late = await restarted.agent('POST', `/changes/${pendingId}/decision`, { decision: 'approve' });
    expect(late.status).toBe(409);
    expect((await late.json()).error.code).toBe('EAGENT_NOT_PENDING');

    // The stored history ended with tool calls: each got an error result, so the next request is valid.
    backend.script({ text: 'I see the last attempt was interrupted.' });
    const next = await restarted.turn(sessionId, 'what happened?');
    expect((await restarted.finished(sessionId, next.turnId)).at(-1)).toMatchObject({ reason: 'end_turn' });
    const request = backend.requests[0]!;
    expect(request.messages.map((message) => (message as { role: string }).role)).toEqual(['user', 'assistant', 'user', 'user']);
    expect((request.messages[1] as { content: Array<{ type: string }> }).content.map((block) => block.type)).toEqual(['thinking', 'text', 'tool_use', 'tool_use']);
    const results = toolResults({ ...request, messages: request.messages.slice(0, 3) });
    expect(results.map((result) => [result.tool_use_id, result.is_error])).toEqual([
      ['toolu_w', true],
      ['toolu_r', true],
    ]);
    expect(results[0]!.content).toContain('The server restarted before this call finished');
    expect(await restarted.exists('Crash.md')).toBe(false);
  });

  it('supplies the outcome of a change that was applied just before the crash, when its event was lost', async () => {
    const t = await start();
    await t.write('Plan.md', 'before\n');
    const gate = deferred();
    t.backend.script(
      { tools: [{ id: 'toolu_w', name: 'edit_note', input: { path: 'Plan.md', edits: [{ old_text: 'before', new_text: 'after' }] } }] },
      { text: 'never finishes', hold: gate.promise },
    );
    const sessionId = await t.session({ writeMode: 'auto' });
    const { turnId } = await t.turn(sessionId, 'edit it');
    const seen = await t.events(sessionId, { until: (event) => event.type === 'tool.finished' });
    const changeId = (seen.find((event) => event.type === 'change.proposed') as { change: { id: string } }).change.id;
    const copy = await crashCopy(t);
    // The file was written and the change record says so, but the power went before the log line did.
    const log = path.join(copy, 'agent', 'sessions', `${sessionId}.events.jsonl`);
    const kept = (await jsonLines<AgentEvent>(log)).filter((event) => event.type !== 'change.applied' && event.type !== 'tool.finished');
    await fs.writeFile(log, kept.map((event) => JSON.stringify(event) + '\n').join(''));
    expect(JSON.parse(await fs.readFile(path.join(copy, 'agent', 'changes', `${changeId}.json`), 'utf8')).change.status).toBe('applied');

    const restarted = await start({ dataDir: copy, server: { vaultDir: t.vaultDir } });
    const events = await restarted.events(sessionId, { until: (event) => event.type === 'turn.finished' });
    expect(events.find((event) => event.type === 'change.applied')).toMatchObject({ changeId, files: [{ op: 'modify', path: 'Plan.md' }] });
    expect(events.some((event) => event.type === 'change.failed')).toBe(false);
    expect(events.at(-1)).toMatchObject({ turnId, reason: 'error', detail: 'server_restarted', changeIds: [changeId], undoable: true });
    // The write is still the user's to undo.
    expect(await (await restarted.agent('POST', `/turns/${turnId}/undo`, {})).json()).toEqual({ restored: ['Plan.md'], conflicts: [] });
    expect(await t.read('Plan.md')).toBe('before\n');
    gate.resolve();
  });

  it('never reuses sequence numbers that were handed out for deltas before a crash', async () => {
    const t = await start();
    const gate = deferred();
    t.backend.script({ text: 'x'.repeat(1400), pauseInText: gate.promise });
    const sessionId = await t.session();
    const reader = t.stream(sessionId, { until: (event, all) => event.type === 'block.delta' && all.length > 60 });
    await reader.ready;
    const { turnId } = await t.turn(sessionId, 'go');
    const seen = await reader.done;
    const lastSeenSeq = seen.at(-1)!.seq;
    const copy = await crashCopy(t);
    // The log has no trace of those deltas: the block never closed.
    const logged = await jsonLines<AgentEvent>(path.join(copy, 'agent', 'sessions', `${sessionId}.events.jsonl`));
    expect(logged.at(-1)!.seq).toBeLessThan(lastSeenSeq);

    const restarted = await start({ dataDir: copy });
    const resumed = await restarted.events(sessionId, { after: lastSeenSeq, until: (event) => event.type === 'turn.finished' });
    expect(resumed).toHaveLength(1);
    expect(resumed[0]).toMatchObject({ type: 'turn.finished', turnId, reason: 'error', detail: 'server_restarted' });
    expect(resumed[0]!.seq).toBeGreaterThan(lastSeenSeq);
    gate.resolve();
  });

  it('survives a torn last line in the logs and files that disagree', async () => {
    const t = await start();
    t.backend.script({ text: 'first answer' });
    const sessionId = await t.session();
    const first = await t.turn(sessionId, 'one');
    await t.finished(sessionId, first.turnId);
    const copy = await crashCopy(t);
    const base = path.join(copy, 'agent', 'sessions', sessionId);

    // A crash in the middle of two appends, and a record that still claims a turn is running.
    await fs.appendFile(`${base}.events.jsonl`, '{"seq":999,"ts":1,"turnId":"t_torn","type":"block.st');
    await fs.appendFile(`${base}.messages.jsonl`, '{"role":"assistant","content":[{"type":"te');
    const meta = JSON.parse(await fs.readFile(`${base}.json`, 'utf8'));
    meta.activeTurn = first.turnId;
    meta.turns = [];
    await fs.writeFile(`${base}.json`, JSON.stringify(meta));
    // And a second session whose record names a turn that never produced an event.
    const ghost = { ...meta, id: 's_ghostsession1', activeTurn: 't_neverstarted', turns: [{ id: 't_neverstarted', startedAt: 1, firstSeq: 1, changeIds: [], outputTokens: 0 }], nextSeq: 1 };
    await fs.writeFile(path.join(copy, 'agent', 'sessions', 's_ghostsession1.json'), JSON.stringify(ghost));
    await fs.writeFile(path.join(copy, 'agent', 'sessions', 'garbage.json'), '{not json');

    const backend = new ScriptedBackend();
    const restarted = await start({ dataDir: copy, backend });
    const detail = await (await restarted.agent('GET', `/sessions/${sessionId}`)).json();
    // The log said the turn had finished; the record follows the log.
    expect(detail.turns).toHaveLength(1);
    expect(detail.turns[0]).toMatchObject({ id: first.turnId, reason: 'end_turn' });
    const ghostDetail = await (await restarted.agent('GET', '/sessions/s_ghostsession1')).json();
    expect(ghostDetail.turns).toEqual([]);
    expect((await (await restarted.agent('GET', '/sessions')).json()).sessions).toHaveLength(2);

    const replay = await restarted.events(sessionId, { until: (event) => event.type === 'turn.finished' });
    expect(reduceBlocks(replay).map((block) => block.text)).toEqual(['first answer']);

    backend.script({ text: 'second answer' });
    const second = await restarted.turn(sessionId, 'two');
    await restarted.finished(sessionId, second.turnId);
    expect(backend.requests[0]!.messages.map((message) => (message as { role: string }).role)).toEqual(['user', 'assistant', 'user']);
    await restarted.hakdoc.agent.service.store.flush();
    // The torn tails are gone and the files are clean JSON lines again.
    const events = await jsonLines<AgentEvent>(`${base}.events.jsonl`);
    expect(events.some((event) => event.seq === 999)).toBe(false);
    expect(await jsonLines<unknown>(`${base}.messages.jsonl`)).toHaveLength(4);
  });

  it('a graceful shutdown ends a running turn as interrupted and stops the upstream request', async () => {
    const t = await startAgentServer();
    const gate = deferred();
    t.backend.script({ text: 'working', hold: gate.promise });
    const sessionId = await t.session();
    const { turnId } = await t.turn(sessionId, 'long job');
    const stream = t.stream(sessionId, { until: (event) => event.type === 'turn.finished' });
    await stream.ready;
    await t.events(sessionId, { until: (event) => event.type === 'block.stop' });
    await t.shutdown();
    expect(t.backend.aborted).toBe(1);
    // The open stream got the final event before the server let go of it.
    expect((await stream.done).at(-1)).toMatchObject({ type: 'turn.finished', turnId, reason: 'error', detail: 'server_restarted' });

    const restarted = await start({ dataDir: t.dataDir });
    const detail = await (await restarted.agent('GET', `/sessions/${sessionId}`)).json();
    expect(detail.turns[0]).toMatchObject({ id: turnId, reason: 'error', detail: 'server_restarted' });
    const replay = await restarted.events(sessionId, { until: (event) => event.type === 'turn.finished' });
    expect(replay.filter((event) => event.type === 'turn.finished')).toHaveLength(1);
  });
});
