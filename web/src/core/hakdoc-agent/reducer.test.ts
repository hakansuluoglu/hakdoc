import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentEventBody } from '@shared/agent/protocol.ts';
import { applyEvent, createTranscript, lastUndoableTurn, pendingChanges, runningTurn, type BlockItem, type ToolItem, type TranscriptState } from './reducer';
import { makeChange } from './testing';

/** Stamps scripted event bodies with ascending sequence numbers, as the session store does. */
function log(...bodies: Array<AgentEventBody & { turnId?: string }>): AgentEvent[] {
  return bodies.map((body, index) => ({ ...body, seq: index + 1, ts: 1000 + index }) as AgentEvent);
}

function reduce(events: AgentEvent[], state: TranscriptState = createTranscript()): TranscriptState {
  for (const event of events) applyEvent(state, event);
  return state;
}

const started = (turnId: string, userText = 'hello'): AgentEventBody & { turnId: string } => ({ type: 'turn.started', turnId, userText, context: { activeFile: 'Plan.md' }, model: 'm', writeMode: 'ask' });
const finished = (turnId: string, extra: Record<string, unknown> = {}): AgentEventBody & { turnId: string } =>
  ({ type: 'turn.finished', turnId, reason: 'end_turn', changeIds: [], undoable: false, ...extra }) as AgentEventBody & { turnId: string };

describe('transcript reducer', () => {
  it('builds a turn from streamed text: deltas append, a full delta replaces', () => {
    const state = reduce(
      log(
        started('t1'),
        { type: 'block.start', turnId: 't1', blockId: '1.0', kind: 'text' },
        { type: 'block.delta', turnId: 't1', blockId: '1.0', text: 'Look' },
        { type: 'block.delta', turnId: 't1', blockId: '1.0', text: 'ing' },
      ),
    );
    const turn = state.turns[0]!;
    expect(turn).toMatchObject({ id: 't1', userText: 'hello', running: true, context: { activeFile: 'Plan.md' } });
    expect(turn.items).toEqual([{ kind: 'text', id: '1.0', text: 'Looking', open: true }]);
    expect(runningTurn(state)).toBe(turn);

    reduce(
      [
        { seq: 5, ts: 1, turnId: 't1', type: 'block.delta', blockId: '1.0', text: 'Looking at the plan.', full: true },
        { seq: 6, ts: 1, turnId: 't1', type: 'block.stop', blockId: '1.0' },
        { seq: 7, ts: 1, turnId: 't1', type: 'turn.finished', reason: 'end_turn', changeIds: [], undoable: false },
      ],
      state,
    );
    expect(turn.items).toEqual([{ kind: 'text', id: '1.0', text: 'Looking at the plan.', open: false }]);
    expect(turn.running).toBe(false);
    expect(runningTurn(state)).toBeNull();
    expect(state.lastSeq).toBe(7);
  });

  it('ignores events it has already applied, so an overlapping replay changes nothing', () => {
    const events = log(started('t1'), { type: 'block.start', turnId: 't1', blockId: '1.0', kind: 'text' }, { type: 'block.delta', turnId: 't1', blockId: '1.0', text: 'Once' });
    const state = reduce(events);
    reduce(events, state);
    expect(state.turns).toHaveLength(1);
    expect((state.turns[0]!.items[0] as BlockItem).text).toBe('Once');
  });

  it('keeps the text of a block whose full text was logged after a tool call made while it was open', () => {
    // An OpenAI-compatible answer keeps its text block open while tool calls start; the log stores
    // the block's full text, numbered as its last delta, when the block closes.
    const state = reduce([
      { seq: 9, ts: 1, turnId: 't1', type: 'turn.started', userText: 'hi', context: {}, model: 'm', writeMode: 'ask' },
      { seq: 10, ts: 1, turnId: 't1', type: 'block.start', blockId: '1.0', kind: 'text' },
      { seq: 21, ts: 1, turnId: 't1', type: 'tool.started', callId: 'c1', name: 'read_note', iteration: 1 },
      { seq: 20, ts: 1, turnId: 't1', type: 'block.delta', blockId: '1.0', text: 'Let me check your daily note first.', full: true },
      { seq: 22, ts: 1, turnId: 't1', type: 'block.stop', blockId: '1.0' },
    ] as AgentEvent[]);
    expect(state.turns[0]!.items[0]).toEqual({ kind: 'text', id: '1.0', text: 'Let me check your daily note first.', open: false });
    expect(state.lastSeq).toBe(22);
    // Anything else below the mark is still ignored.
    reduce([{ seq: 15, ts: 1, turnId: 't1', type: 'block.delta', blockId: '1.0', text: ' again' }] as AgentEvent[], state);
    expect((state.turns[0]!.items[0] as BlockItem).text).toBe('Let me check your daily note first.');
  });

  it('shows a block whose start was before the replay point', () => {
    const state = reduce(log(started('t1'), { type: 'block.delta', turnId: 't1', blockId: '2.0', text: 'so far', full: true }));
    expect(state.turns[0]!.items).toEqual([{ kind: 'text', id: '2.0', text: 'so far', open: true }]);
  });

  it('drops a thinking block that ends empty and keeps one with a summary', () => {
    const state = reduce(
      log(
        started('t1'),
        { type: 'block.start', turnId: 't1', blockId: '1.0', kind: 'thinking' },
        { type: 'block.stop', turnId: 't1', blockId: '1.0' },
        { type: 'block.start', turnId: 't1', blockId: '1.1', kind: 'thinking' },
        { type: 'block.delta', turnId: 't1', blockId: '1.1', text: 'Tick the box.', full: true },
        { type: 'block.stop', turnId: 't1', blockId: '1.1' },
      ),
    );
    expect(state.turns[0]!.items).toEqual([{ kind: 'thinking', id: '1.1', text: 'Tick the box.', open: false }]);
  });

  it('follows a tool call from start to result', () => {
    const state = reduce(
      log(
        started('t1'),
        { type: 'tool.started', turnId: 't1', callId: 'c1', name: 'read_note', iteration: 1 },
        { type: 'tool.input', turnId: 't1', callId: 'c1', name: 'read_note', input: { path: 'Plan.md' } },
      ),
    );
    const tool = state.turns[0]!.items[0] as ToolItem;
    expect(tool).toMatchObject({ kind: 'tool', id: 'c1', name: 'read_note', status: 'running', input: { path: 'Plan.md' } });
    reduce([{ seq: 4, ts: 1, turnId: 't1', type: 'tool.finished', callId: 'c1', ok: false, summary: 'No such note' }], state);
    expect(tool).toMatchObject({ status: 'error', summary: 'No such note' });
  });

  it('drops the blocks and tool chips of an iteration that is issued again', () => {
    const state = reduce(
      log(
        started('t1'),
        { type: 'block.start', turnId: 't1', blockId: '1.0', kind: 'text' },
        { type: 'block.delta', turnId: 't1', blockId: '1.0', text: 'first step' },
        { type: 'block.stop', turnId: 't1', blockId: '1.0' },
        { type: 'tool.started', turnId: 't1', callId: 'c1', name: 'read_note', iteration: 1 },
        { type: 'tool.finished', turnId: 't1', callId: 'c1', ok: true, summary: 'Read Plan.md' },
        { type: 'block.start', turnId: 't1', blockId: '2.0', kind: 'text' },
        { type: 'block.delta', turnId: 't1', blockId: '2.0', text: 'half an ans' },
        { type: 'tool.started', turnId: 't1', callId: 'c2', name: 'edit_note', iteration: 2 },
        { type: 'turn.retrying', turnId: 't1', iteration: 2 },
      ),
    );
    const turn = state.turns[0]!;
    expect(turn.retrying).toBe(true);
    expect(turn.items.map((item) => item.id)).toEqual(['1.0', 'c1']);
    // The retried request reuses the ids.
    reduce([{ seq: 11, ts: 1, turnId: 't1', type: 'block.start', blockId: '2.0', kind: 'text' }], state);
    expect(turn.retrying).toBe(false);
    expect(turn.items.map((item) => item.id)).toEqual(['1.0', 'c1', '2.0']);
  });

  it('marks a tool chip without a result as not run when the turn ends', () => {
    const state = reduce(log(started('t1'), { type: 'tool.started', turnId: 't1', callId: 'c1', name: 'write_note', iteration: 1 }, finished('t1', { reason: 'max_tokens', detail: 'max_tokens' })));
    expect(state.turns[0]!.items[0]).toMatchObject({ status: 'not-run' });
    expect(state.turns[0]).toMatchObject({ reason: 'max_tokens', detail: 'max_tokens', running: false });
  });

  it('tracks a change through proposal, approval and undo, and ties it to its tool call', () => {
    const change = makeChange({ id: 'c_1', turnId: 't1', callId: 'call1' });
    const state = reduce(
      log(
        started('t1'),
        { type: 'tool.started', turnId: 't1', callId: 'call1', name: 'edit_note', iteration: 1 },
        { type: 'change.proposed', turnId: 't1', change },
      ),
    );
    expect(pendingChanges(state).map((item) => item.id)).toEqual(['c_1']);
    expect(state.turns[0]!.items.map((item) => item.kind)).toEqual(['tool', 'change']);
    expect((state.turns[0]!.items[0] as ToolItem).changeId).toBe('c_1');

    reduce([{ seq: 4, ts: 1, turnId: 't1', type: 'change.applied', changeId: 'c_1', files: [{ op: 'modify', path: 'Plan.md' }] }], state);
    expect(state.changes.get('c_1')!.status).toBe('applied');
    expect(pendingChanges(state)).toEqual([]);

    reduce([{ seq: 5, ts: 1, turnId: 't1', type: 'turn.finished', reason: 'end_turn', changeIds: ['c_1'], undoable: true }], state);
    expect(lastUndoableTurn(state)?.id).toBe('t1');

    reduce([{ seq: 6, ts: 1, turnId: 't1', type: 'change.undone', changeId: 'c_1', restored: ['Plan.md'], conflicts: [] }], state);
    expect(state.changes.get('c_1')!.status).toBe('undone');
  });

  it('keeps a change applied when its undo met only conflicts', () => {
    const change = makeChange({ id: 'c_1', turnId: 't1', status: 'pending' });
    const state = reduce(
      log(
        started('t1'),
        { type: 'change.proposed', turnId: 't1', change },
        { type: 'change.applied', turnId: 't1', changeId: 'c_1', files: [] },
        { type: 'change.undone', turnId: 't1', changeId: 'c_1', restored: [], conflicts: [{ path: 'Plan.md', reason: 'modified_since' }] },
      ),
    );
    expect(state.changes.get('c_1')!.status).toBe('applied');
  });

  it('records why a change was not applied', () => {
    const state = reduce(
      log(
        started('t1'),
        { type: 'change.proposed', turnId: 't1', change: makeChange({ id: 'c_1', turnId: 't1' }) },
        { type: 'change.rejected', turnId: 't1', changeId: 'c_1', by: 'user', note: 'keep the old wording' },
        { type: 'change.proposed', turnId: 't1', change: makeChange({ id: 'c_2', turnId: 't1' }) },
        { type: 'change.rejected', turnId: 't1', changeId: 'c_2', by: 'timeout' },
        { type: 'change.proposed', turnId: 't1', change: makeChange({ id: 'c_3', turnId: 't1' }) },
        { type: 'change.failed', turnId: 't1', changeId: 'c_3', status: 'stale', error: 'The file changed since it was read.' },
      ),
    );
    expect(state.changes.get('c_1')).toMatchObject({ status: 'rejected', note: 'keep the old wording' });
    expect(state.changes.get('c_2')).toMatchObject({ status: 'rejected', error: 'timeout' });
    expect(state.changes.get('c_3')).toMatchObject({ status: 'stale', error: 'The file changed since it was read.' });
  });

  it('closes a change that was still waiting when the server restarted', () => {
    const state = reduce(
      log(started('t1'), { type: 'change.proposed', turnId: 't1', change: makeChange({ id: 'c_1', turnId: 't1' }) }, finished('t1', { reason: 'error', detail: 'server_restarted' })),
    );
    expect(state.changes.get('c_1')).toMatchObject({ status: 'failed', error: 'server_restarted' });
    expect(pendingChanges(state)).toEqual([]);
  });

  it('undoes a whole turn, and only the latest turn that changed files can be undone', () => {
    const state = reduce(
      log(
        started('t1'),
        { type: 'change.proposed', turnId: 't1', change: makeChange({ id: 'c_1', turnId: 't1' }) },
        { type: 'change.applied', turnId: 't1', changeId: 'c_1', files: [] },
        finished('t1', { undoable: true, changeIds: ['c_1'] }),
        started('t2', 'and another'),
        { type: 'change.proposed', turnId: 't2', change: makeChange({ id: 'c_2', turnId: 't2' }) },
        { type: 'change.applied', turnId: 't2', changeId: 'c_2', files: [] },
        finished('t2', { undoable: true, changeIds: ['c_2'] }),
        started('t3', 'just a question'),
        finished('t3'),
      ),
    );
    expect(lastUndoableTurn(state)?.id).toBe('t2');
    reduce([{ seq: 11, ts: 1, turnId: 't2', type: 'turn.undone', restored: ['Plan.md'], conflicts: [] }], state);
    expect(state.turns[1]).toMatchObject({ undone: true, undoable: false });
    expect(state.changes.get('c_2')!.status).toBe('undone');
    // The earlier turn's changes now lie under an undone one: the server allows only the latest.
    expect(lastUndoableTurn(state)).toBeNull();
  });

  it('has nothing left to undo as a turn once each of its changes was undone by itself', () => {
    const state = reduce(
      log(
        started('t1'),
        { type: 'change.proposed', turnId: 't1', change: makeChange({ id: 'c_1', turnId: 't1' }) },
        { type: 'change.applied', turnId: 't1', changeId: 'c_1', files: [] },
        finished('t1', { undoable: true, changeIds: ['c_1'] }),
      ),
    );
    expect(lastUndoableTurn(state)?.id).toBe('t1');
    reduce([{ seq: 5, ts: 1, turnId: 't1', type: 'change.undone', changeId: 'c_1', restored: ['Plan.md'], conflicts: [] }], state);
    expect(lastUndoableTurn(state)).toBeNull();
  });

  it('keeps a turn undoable when the undo met a conflict', () => {
    const state = reduce(
      log(
        started('t1'),
        { type: 'change.proposed', turnId: 't1', change: makeChange({ id: 'c_1', turnId: 't1' }) },
        { type: 'change.applied', turnId: 't1', changeId: 'c_1', files: [] },
        finished('t1', { undoable: true }),
        { type: 'turn.undone', turnId: 't1', restored: [], conflicts: [{ path: 'Plan.md', reason: 'modified_since' }] },
      ),
    );
    expect(state.turns[0]).toMatchObject({ undone: false, undoable: true, undo: { conflicts: [{ path: 'Plan.md' }] } });
  });

  it('records a write made by an outside agent as a turn of its own', () => {
    const state = reduce(
      log(
        { type: 'turn.started', turnId: 't1', userText: '', context: {}, model: 'external', writeMode: 'auto', external: { client: 'claude-code' } },
        { type: 'tool.started', turnId: 't1', callId: 'mcp_1', name: 'append_to_note', iteration: 1 },
        { type: 'change.proposed', turnId: 't1', change: makeChange({ id: 'c_1', turnId: 't1', callId: 'mcp_1' }) },
        { type: 'change.applied', turnId: 't1', changeId: 'c_1', files: [] },
        { type: 'tool.finished', turnId: 't1', callId: 'mcp_1', ok: true, summary: 'Append to Plan.md', changeId: 'c_1' },
        finished('t1', { undoable: true, changeIds: ['c_1'] }),
      ),
    );
    expect(state.turns[0]).toMatchObject({ external: { client: 'claude-code' }, running: false });
    expect(state.changes.get('c_1')!.status).toBe('applied');
  });

  it('keeps usage and session changes', () => {
    const state = reduce(
      log(
        started('t1'),
        { type: 'usage', turnId: 't1', inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, turnOutputTokens: 120, turnOutputLimit: 48000 },
        { type: 'session.updated', title: 'Plans for March', writeMode: 'auto' },
      ),
    );
    expect(state.turns[0]).toMatchObject({ outputTokens: 120, outputLimit: 48000 });
    expect(state.meta).toEqual({ title: 'Plans for March', writeMode: 'auto' });
  });

  it('ignores events of a turn it never saw start', () => {
    const state = reduce(log({ type: 'block.start', turnId: 'unknown', blockId: '1.0', kind: 'text' }));
    expect(state.turns).toEqual([]);
    expect(state.lastSeq).toBe(1);
  });
});
