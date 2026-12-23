import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentEvent, Change } from '../../shared/agent/protocol.ts';
import type { VaultChange } from '../vault/watcher.ts';
import { deferred, ScriptedBackend, startAgentServer, toolResults, type AgentTestServer, type ScriptedCall } from './agent-helpers.ts';

let t: AgentTestServer;

beforeEach(async () => {
  t = await startAgentServer();
  await t.write('Plan.md', '# Plan\n\n- [ ] first item\n- [ ] second item\n');
});

afterEach(() => t.stop());

/** Start a turn in which the scripted model issues `tools`, then says "done". */
async function begin(sessionId: string, tools: ScriptedCall[], closing = 'done'): Promise<{ turnId: string; seq: number }> {
  t.backend.script({ tools }, { text: closing });
  return t.turn(sessionId, 'make the change');
}

async function proposed(sessionId: string, after = 0): Promise<Change> {
  const events = await t.events(sessionId, { after, until: (event) => event.type === 'change.proposed' });
  return (events.at(-1) as Extract<AgentEvent, { type: 'change.proposed' }>).change;
}

const decide = (changeId: string, body: unknown) => t.agent('POST', `/changes/${changeId}/decision`, body);
const lastResults = () => toolResults(t.backend.requests.at(-1)!);
const ofType = <T extends AgentEvent['type']>(events: AgentEvent[], type: T) => events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type);

describe('ask mode', () => {
  it('proposes a diff, touches nothing until the user approves, then applies and tells every client', async () => {
    const changes: VaultChange[] = [];
    t.hakdoc.watcher.on('change', (change) => changes.push(change));
    const sessionId = await t.session();
    const { turnId } = await begin(sessionId, [
      { id: 'toolu_e', name: 'edit_note', input: { path: 'Plan.md', edits: [{ old_text: '- [ ] first item', new_text: '- [x] first item\n- [ ] a new item' }] } },
    ]);
    const change = await proposed(sessionId);

    expect(change).toMatchObject({ sessionId, turnId, callId: 'toolu_e', tool: 'edit_note', status: 'pending', summary: 'Edit Plan.md (+2 −1)' });
    expect(change.id).toMatch(/^c_[A-Za-z0-9_-]{12}$/);
    expect(change.files).toHaveLength(1);
    expect(change.files[0]).toMatchObject({ op: 'modify', path: 'Plan.md', added: 2, removed: 1, diffTruncated: false });
    expect(change.files[0]!.baseHash).toMatch(/^[0-9a-f]{64}$/);
    expect(change.files[0]!.newHash).toMatch(/^[0-9a-f]{64}$/);
    expect(change.files[0]!.diff).toBe(
      ['--- Plan.md', '+++ Plan.md', '@@ -1,4 +1,5 @@', ' # Plan', ' ', '-- [ ] first item', '+- [x] first item', '+- [ ] a new item', ' - [ ] second item', ''].join('\n'),
    );
    // Nothing on disk yet, and the turn is waiting.
    expect(await t.read('Plan.md')).toBe('# Plan\n\n- [ ] first item\n- [ ] second item\n');
    const waiting = await (await t.agent('GET', `/sessions/${sessionId}`)).json();
    expect(waiting.session.running).toBe(true);
    expect(waiting.pendingChanges.map((pending: Change) => pending.id)).toEqual([change.id]);
    const contents = await (await t.agent('GET', `/changes/${change.id}`)).json();
    expect(contents.files).toEqual([{ path: 'Plan.md', before: '# Plan\n\n- [ ] first item\n- [ ] second item\n', after: '# Plan\n\n- [x] first item\n- [ ] a new item\n- [ ] second item\n' }]);

    const decision = await decide(change.id, { decision: 'approve' });
    // The call returns after the write was attempted.
    expect(await decision.json()).toEqual({ status: 'applied' });
    expect(await t.read('Plan.md')).toBe('# Plan\n\n- [x] first item\n- [ ] a new item\n- [ ] second item\n');

    const events = await t.finished(sessionId, turnId);
    expect(ofType(events, 'change.applied')[0]).toMatchObject({ changeId: change.id, files: [{ op: 'modify', path: 'Plan.md' }] });
    expect(ofType(events, 'tool.finished')[0]).toMatchObject({ callId: 'toolu_e', ok: true, summary: 'Edit Plan.md (+2 −1)', changeId: change.id });
    expect(events.at(-1)).toMatchObject({ reason: 'end_turn', changeIds: [change.id], undoable: true });
    expect(JSON.parse(lastResults()[0]!.content)).toEqual({ status: 'applied', path: 'Plan.md', change_id: change.id });

    // The write went through the vault layer with the agent as its origin, so open clients see it live.
    await expect.poll(() => changes.some((item) => item.path === 'Plan.md' && item.origin === `agent:${turnId}`)).toBe(true);
    expect((await (await t.agent('GET', `/changes/${change.id}`)).json()).change.status).toBe('applied');

    // Deciding twice, or deciding something that does not exist.
    const again = await decide(change.id, { decision: 'reject' });
    expect(again.status).toBe(409);
    expect((await again.json()).error.code).toBe('EAGENT_NOT_PENDING');
    expect((await decide('c_doesnotexist1', { decision: 'approve' })).status).toBe(404);
    expect((await decide(change.id, { decision: 'maybe' })).status).toBe(400);
  });

  it('a rejection leaves the file alone and tells the model, with the user\'s note', async () => {
    const sessionId = await t.session();
    const { turnId } = await begin(sessionId, [{ name: 'write_note', input: { path: 'New.md', content: 'hello' } }]);
    const change = await proposed(sessionId);
    expect(change.files[0]).toMatchObject({ op: 'create', path: 'New.md', baseHash: null, baseMtime: 0, added: 1, removed: 0 });
    expect(change.summary).toBe('Create New.md (+1 −0)');

    expect(await (await decide(change.id, { decision: 'reject', note: 'Put it in the Projects folder instead.' })).json()).toEqual({ status: 'rejected' });
    const events = await t.finished(sessionId, turnId);
    expect(ofType(events, 'change.rejected')[0]).toMatchObject({ changeId: change.id, by: 'user', note: 'Put it in the Projects folder instead.' });
    expect(events.at(-1)).toMatchObject({ reason: 'end_turn', undoable: false });
    expect(lastResults()[0]).toMatchObject({ is_error: true, content: 'The user declined this change. Put it in the Projects folder instead.' });
    expect(await t.exists('New.md')).toBe(false);
    expect((await (await t.agent('GET', `/changes/${change.id}`)).json()).change).toMatchObject({ status: 'rejected', note: 'Put it in the Projects folder instead.' });
  });

  it('"approve all for this turn" applies the later writes of the turn without asking, and only of that turn', async () => {
    const sessionId = await t.session();
    const { turnId } = await begin(sessionId, [
      { name: 'write_note', input: { path: 'One.md', content: '1' } },
      { name: 'write_note', input: { path: 'Two.md', content: '2' } },
      { name: 'append_to_note', input: { path: 'Plan.md', content: '- [ ] third item' } },
    ]);
    const first = await proposed(sessionId);
    await decide(first.id, { decision: 'approve', applyToTurn: true });
    const events = await t.finished(sessionId, turnId);
    expect(ofType(events, 'change.applied')).toHaveLength(3);
    expect(await t.read('Two.md')).toBe('2');
    expect(await t.read('Plan.md')).toBe('# Plan\n\n- [ ] first item\n- [ ] second item\n- [ ] third item\n');

    // The next turn asks again.
    const next = await begin(sessionId, [{ name: 'write_note', input: { path: 'Three.md', content: '3' } }]);
    const pending = await proposed(sessionId, events.at(-1)!.seq);
    expect(await t.exists('Three.md')).toBe(false);
    await decide(pending.id, { decision: 'approve' });
    await t.finished(sessionId, next.turnId);
    expect(await t.read('Three.md')).toBe('3');
  });

  it('a change nobody answers is rejected after the timeout', async () => {
    await t.agent('PUT', '/settings', { limits: { approvalTimeoutMs: 1000 } });
    const sessionId = await t.session();
    const { turnId } = await begin(sessionId, [{ name: 'write_note', input: { path: 'Late.md', content: 'x' } }]);
    const events = await t.finished(sessionId, turnId);
    expect(ofType(events, 'change.rejected')[0]).toMatchObject({ by: 'timeout' });
    expect(lastResults()[0]).toMatchObject({ is_error: true, content: 'No response from the user; the change was not applied.' });
    expect(await t.exists('Late.md')).toBe(false);
  });

  it('detects that the file changed while the change was waiting, and writes nothing', async () => {
    const sessionId = await t.session();
    const { turnId } = await begin(sessionId, [
      { name: 'edit_note', input: { path: 'Plan.md', edits: [{ old_text: 'first item', new_text: 'FIRST' }] } },
    ]);
    const change = await proposed(sessionId);
    // The user keeps typing in the note while the approval card is open.
    await t.write('Plan.md', '# Plan\n\n- [ ] first item\n- [ ] second item\n- [ ] typed by the user meanwhile\n');

    const decision = await (await decide(change.id, { decision: 'approve' })).json();
    expect(decision.status).toBe('stale');
    const events = await t.finished(sessionId, turnId);
    expect(ofType(events, 'change.failed')[0]).toMatchObject({ changeId: change.id, status: 'stale' });
    expect(lastResults()[0]).toMatchObject({ is_error: true, content: 'The file changed since it was read. Read it again and retry.' });
    expect(await t.read('Plan.md')).toContain('typed by the user meanwhile');
    expect(await t.read('Plan.md')).not.toContain('FIRST');
    expect(events.at(-1)).toMatchObject({ undoable: false });
  });

  it('a file that appears where a new note was to be created makes the change stale', async () => {
    const sessionId = await t.session();
    const { turnId } = await begin(sessionId, [{ name: 'write_note', input: { path: 'Fresh.md', content: 'from the agent' } }]);
    const change = await proposed(sessionId);
    await t.write('Fresh.md', 'the user got there first');
    expect((await (await decide(change.id, { decision: 'approve' })).json()).status).toBe('stale');
    await t.finished(sessionId, turnId);
    expect(await t.read('Fresh.md')).toBe('the user got there first');
  });
});

describe('auto mode', () => {
  it('applies at once, still shows the diff card, and the turn stays undoable', async () => {
    const sessionId = await t.session({ writeMode: 'auto' });
    const { turnId } = await begin(sessionId, [
      { name: 'append_to_note', input: { path: 'Log.md', content: 'first entry' } },
      { name: 'append_to_note', input: { path: 'Log.md', content: 'second entry', heading: 'Later' } },
      { name: 'append_to_note', input: { path: 'Log.md', content: 'third entry', heading: 'later' } },
    ]);
    const events = await t.finished(sessionId, turnId);
    expect(events.map((event) => event.type).filter((type) => type.startsWith('change.'))).toEqual([
      'change.proposed',
      'change.applied',
      'change.proposed',
      'change.applied',
      'change.proposed',
      'change.applied',
    ]);
    expect(await t.read('Log.md')).toBe('first entry\n\n## Later\n\nsecond entry\nthird entry\n');
    expect(events.at(-1)).toMatchObject({ reason: 'end_turn', undoable: true });
    expect(ofType(events, 'change.proposed').map((event) => event.change.files[0]!.op)).toEqual(['create', 'modify', 'modify']);
  });

  it('the mode is the session\'s at the moment the call runs, and the tool list does not depend on it', async () => {
    const ask = await t.session({ writeMode: 'ask' });
    const auto = await t.session({ writeMode: 'auto' });
    t.backend.script({ text: 'a' }, { text: 'b' });
    await t.finished(ask, (await t.turn(ask, 'hi')).turnId);
    await t.finished(auto, (await t.turn(auto, 'hi')).turnId);
    expect(t.backend.requests[0]?.tools).toEqual(t.backend.requests[1]?.tools);
    expect(t.backend.requests[0]?.system).toBe(t.backend.requests[1]?.system);
    const context = (request: number) => (t.backend.requests[request]!.messages[0] as { content: Array<{ text: string }> }).content[0]!.text;
    expect(context(0)).toContain('write_mode: ask');
    expect(context(1)).toContain('write_mode: auto');

    await t.agent('PATCH', `/sessions/${ask}`, { writeMode: 'auto' });
    const { turnId } = await begin(ask, [{ name: 'write_note', input: { path: 'Now.md', content: 'auto' } }]);
    await t.finished(ask, turnId);
    expect(await t.read('Now.md')).toBe('auto');
  });

  it('edit_note needs each old_text to match exactly once, and applies all edits or none', async () => {
    await t.write('Dup.md', 'one two one\nthree $1 three\n');
    const sessionId = await t.session({ writeMode: 'auto' });
    const { turnId } = await begin(sessionId, [
      { name: 'edit_note', input: { path: 'Dup.md', edits: [{ old_text: 'two', new_text: '2' }, { old_text: 'one', new_text: '1' }] } },
      { name: 'edit_note', input: { path: 'Dup.md', edits: [{ old_text: 'missing', new_text: 'x' }] } },
      { name: 'edit_note', input: { path: 'Dup.md', edits: [{ old_text: 'one', new_text: 'ONE', replace_all: true }, { old_text: '$1', new_text: '$& $1 \\n' }] } },
      { name: 'edit_note', input: { path: 'Nope.md', edits: [{ old_text: 'a', new_text: 'b' }] } },
      { name: 'edit_note', input: { path: 'Dup.md', edits: [{ old_text: 'ONE', new_text: 'ONE', replace_all: true }] } },
      { name: 'write_note', input: { path: 'Dup.md', content: 'replaced' } },
    ]);
    await t.finished(sessionId, turnId);
    const results = lastResults();
    expect(results[0]).toMatchObject({ is_error: true });
    expect(results[0]!.content).toContain('edits[1].old_text occurs 2 times in Dup.md');
    expect(results[1]!.content).toContain('edits[0].old_text was not found in Dup.md (0 matches)');
    expect(results[2]!.is_error).toBe(false);
    expect(results[3]!.content).toBe('Nope.md does not exist. Use write_note to create it.');
    expect(results[4]!.content).toBe('The edits leave Dup.md unchanged.');
    expect(results[5]!.content).toContain('Dup.md already exists');
    // The first call changed nothing (its second edit failed); the third took the replacement text literally.
    expect(await t.read('Dup.md')).toBe('ONE two ONE\nthree $& $1 \\n three\n');
  });

  it('refuses to replace a whole note on the strength of an outdated read', async () => {
    const sessionId = await t.session({ writeMode: 'auto' });
    t.backend.script({ tools: [{ name: 'read_note', input: { path: 'Plan.md' } }] }, { text: 'read it' });
    await t.finished(sessionId, (await t.turn(sessionId, 'read the plan')).turnId);
    await t.write('Plan.md', '# Plan\n\nrewritten by the user\n');

    const { turnId } = await begin(sessionId, [
      { name: 'write_note', input: { path: 'Plan.md', content: 'agent version', if_exists: 'overwrite' } },
      { name: 'read_note', input: { path: 'Plan.md' } },
      { name: 'write_note', input: { path: 'Plan.md', content: 'agent version', if_exists: 'overwrite' } },
    ]);
    const events = await t.finished(sessionId, turnId);
    const results = lastResults();
    expect(results[0]).toMatchObject({ is_error: true, content: 'The file changed since it was read. Read it again and retry.' });
    // After reading again the same call goes through.
    expect(results[2]!.is_error).toBe(false);
    expect(await t.read('Plan.md')).toBe('agent version');
    expect(ofType(events, 'change.proposed')).toHaveLength(1);
  });

  it('long strings in a tool input are left out of the event log', async () => {
    const sessionId = await t.session({ writeMode: 'auto' });
    const body = 'secret-body-marker '.repeat(200);
    const { turnId } = await begin(sessionId, [{ name: 'write_note', input: { path: 'Long.md', content: body } }]);
    const events = await t.finished(sessionId, turnId);
    expect(ofType(events, 'tool.input')[0]!.input).toEqual({ path: 'Long.md', content: { $omitted: body.length } });
    expect(await t.read('Long.md')).toBe(body);
  });
});

describe('undo', () => {
  async function autoTurn(sessionId: string, tools: ScriptedCall[]): Promise<{ turnId: string; events: AgentEvent[] }> {
    const { turnId, seq } = await begin(sessionId, tools);
    return { turnId, events: await t.finished(sessionId, turnId, seq - 1) };
  }
  const undo = (turnId: string, body: unknown = {}) => t.agent('POST', `/turns/${turnId}/undo`, body);

  it('reverts a whole turn: restores edited files, trashes created ones, moves moved ones back', async () => {
    await t.write('Notes/Source.md', 'see [[Target]]\n');
    await t.write('Notes/Target.md', '# Target\n');
    const sessionId = await t.session({ writeMode: 'auto' });
    const { turnId, events } = await autoTurn(sessionId, [
      { name: 'edit_note', input: { path: 'Plan.md', edits: [{ old_text: 'first item', new_text: 'FIRST' }] } },
      { name: 'edit_note', input: { path: 'Plan.md', edits: [{ old_text: 'second item', new_text: 'SECOND' }] } },
      { name: 'write_note', input: { path: 'Created.md', content: 'new note' } },
      { name: 'move_path', input: { from: 'Notes/Target.md', to: 'Archive/Renamed.md' } },
      { name: 'append_to_note', input: { path: 'Archive/Renamed.md', content: 'appended after the move' } },
    ]);
    expect(events.at(-1)).toMatchObject({ undoable: true });
    expect(await t.read('Plan.md')).toBe('# Plan\n\n- [ ] FIRST\n- [ ] SECOND\n');
    expect(await t.read('Notes/Source.md')).toBe('see [[Renamed]]\n');
    expect(await t.read('Archive/Renamed.md')).toBe('# Target\nappended after the move\n');
    expect(await t.exists('Notes/Target.md')).toBe(false);

    const result = await (await undo(turnId)).json();
    expect(result.conflicts).toEqual([]);
    expect([...result.restored].sort()).toEqual(['Archive/Renamed.md', 'Created.md', 'Notes/Source.md', 'Notes/Target.md', 'Plan.md']);
    // Two edits of the same note: undo returns to the state before the turn, not between the edits.
    expect(await t.read('Plan.md')).toBe('# Plan\n\n- [ ] first item\n- [ ] second item\n');
    expect(await t.read('Notes/Target.md')).toBe('# Target\n');
    expect(await t.read('Notes/Source.md')).toBe('see [[Target]]\n');
    expect(await t.exists('Archive/Renamed.md')).toBe(false);
    // A created note goes to the trash, not away for good.
    expect(await t.exists('Created.md')).toBe(false);
    expect(await t.read('.trash/Created.md')).toBe('new note');

    const after = await t.events(sessionId, { until: (event) => event.type === 'turn.undone' });
    expect(after.at(-1)).toMatchObject({ type: 'turn.undone', turnId, conflicts: [] });
    const detail = await (await t.agent('GET', `/sessions/${sessionId}`)).json();
    expect(detail.turns[0]).toMatchObject({ undone: true, undoable: false });
    for (const changeId of detail.turns[0].changeIds) {
      expect((await (await t.agent('GET', `/changes/${changeId}`)).json()).change.status).toBe('undone');
    }
    // Undoing twice is refused: there is nothing left to undo.
    const again = await undo(turnId);
    expect(again.status).toBe(400);

    // The model hears about it in the next user message, and its history was not touched.
    t.backend.script({ text: 'understood' });
    await t.finished(sessionId, (await t.turn(sessionId, 'try something else')).turnId);
    const request = t.backend.requests.at(-1)!;
    const userBlocks = (request.messages.at(-1) as { content: Array<{ text: string }> }).content.map((block) => block.text);
    expect(userBlocks[0]).toMatch(/^\[HakDoc\] The user undid the file changes of the previous turn: /);
    expect(userBlocks[0]).toContain('Plan.md');
    expect(userBlocks.at(-1)).toBe('try something else');
    expect(request.messages.slice(0, 4).map((message) => (message as { role: string }).role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    // Said once, not again.
    t.backend.script({ text: 'ok' });
    await t.finished(sessionId, (await t.turn(sessionId, 'and more')).turnId);
    expect(JSON.stringify(t.backend.requests.at(-1)!.messages.at(-1))).not.toContain('undid');
  });

  it('skips a file the user changed after the turn, unless forced', async () => {
    const sessionId = await t.session({ writeMode: 'auto' });
    const { turnId } = await autoTurn(sessionId, [
      { name: 'edit_note', input: { path: 'Plan.md', edits: [{ old_text: 'first item', new_text: 'FIRST' }] } },
      { name: 'write_note', input: { path: 'Created.md', content: 'new note' } },
      { name: 'write_note', input: { path: 'Gone.md', content: 'will be deleted by the user' } },
    ]);
    await t.write('Plan.md', '# Plan\n\nthe user rewrote this after the turn\n');
    await fs.rm(path.join(t.vaultDir, 'Gone.md'));

    const result = await (await undo(turnId)).json();
    expect(result.restored).toEqual(['Created.md']);
    expect(result.conflicts).toEqual([{ path: 'Plan.md', reason: 'modified_since' }]);
    expect(await t.read('Plan.md')).toContain('the user rewrote this');
    const detail = await (await t.agent('GET', `/sessions/${sessionId}`)).json();
    expect(detail.turns[0].undone).toBeUndefined();

    const forced = await (await undo(turnId, { force: true })).json();
    expect(forced).toEqual({ restored: ['Plan.md'], conflicts: [] });
    expect(await t.read('Plan.md')).toBe('# Plan\n\n- [ ] first item\n- [ ] second item\n');
    expect((await (await t.agent('GET', `/sessions/${sessionId}`)).json()).turns[0].undone).toBe(true);
  });

  it('only the latest turn that changed files can be undone, and not while a turn runs', async () => {
    const sessionId = await t.session({ writeMode: 'auto' });
    const first = await autoTurn(sessionId, [{ name: 'write_note', input: { path: 'A.md', content: 'a' } }]);
    const second = await autoTurn(sessionId, [{ name: 'write_note', input: { path: 'B.md', content: 'b' } }]);
    t.backend.script({ text: 'no changes in this one' });
    await t.finished(sessionId, (await t.turn(sessionId, 'just talk')).turnId);

    const older = await undo(first.turnId);
    expect(older.status).toBe(400);
    expect((await undo('t_doesnotexist1')).status).toBe(404);

    const gate = deferred();
    t.backend.script({ text: 'busy', hold: gate.promise });
    const running = await t.turn(sessionId, 'long');
    const busy = await undo(second.turnId);
    expect(busy.status).toBe(409);
    expect((await busy.json()).error.code).toBe('EAGENT_BUSY');
    gate.resolve();
    await t.finished(sessionId, running.turnId);

    expect((await (await undo(second.turnId)).json()).restored).toEqual(['B.md']);
    // With the second one undone, the first is the latest again.
    expect((await (await undo(first.turnId)).json()).restored).toEqual(['A.md']);
    expect(await t.exists('A.md')).toBe(false);
    expect(await t.exists('B.md')).toBe(false);
  });

  it('reverts a single change, and a later undo of the turn still ends at the state before the turn', async () => {
    const sessionId = await t.session({ writeMode: 'auto' });
    const { turnId, events } = await autoTurn(sessionId, [
      { name: 'edit_note', input: { path: 'Plan.md', edits: [{ old_text: 'first item', new_text: 'FIRST' }] } },
      { name: 'write_note', input: { path: 'Created.md', content: 'new note' } },
      { name: 'edit_note', input: { path: 'Plan.md', edits: [{ old_text: 'second item', new_text: 'SECOND' }] } },
    ]);
    const [firstEdit, creation, secondEdit] = ofType(events, 'change.proposed').map((event) => event.change.id);
    const undoChange = (id: string, body: unknown = {}) => t.agent('POST', `/changes/${id}/undo`, body);

    // The first edit is no longer what is on disk (the second edit followed it): a conflict, nothing touched.
    const blocked = await (await undoChange(firstEdit!)).json();
    expect(blocked).toEqual({ restored: [], conflicts: [{ path: 'Plan.md', reason: 'modified_since' }] });
    expect(await t.read('Plan.md')).toBe('# Plan\n\n- [ ] FIRST\n- [ ] SECOND\n');

    expect(await (await undoChange(secondEdit!)).json()).toEqual({ restored: ['Plan.md'], conflicts: [] });
    expect(await t.read('Plan.md')).toBe('# Plan\n\n- [ ] FIRST\n- [ ] second item\n');
    expect(await (await undoChange(creation!)).json()).toEqual({ restored: ['Created.md'], conflicts: [] });
    expect(await t.exists('Created.md')).toBe(false);
    expect((await (await t.agent('GET', `/changes/${secondEdit}`)).json()).change.status).toBe('undone');
    expect((await undoChange(secondEdit!)).status).toBe(400);
    expect((await undoChange('c_doesnotexist1')).status).toBe(404);
    const stream = await t.events(sessionId, { until: (event, all) => all.filter((item) => item.type === 'change.undone').length === 3 });
    expect(ofType(stream, 'change.undone').map((event) => event.changeId)).toEqual([firstEdit, secondEdit, creation]);

    // Now the whole turn: only the first edit is left to revert, and nothing conflicts.
    const result = await (await t.agent('POST', `/turns/${turnId}/undo`, {})).json();
    expect(result).toEqual({ restored: ['Plan.md'], conflicts: [] });
    expect(await t.read('Plan.md')).toBe('# Plan\n\n- [ ] first item\n- [ ] second item\n');

    t.backend.script({ text: 'ok' });
    await t.finished(sessionId, (await t.turn(sessionId, 'next')).turnId);
    const blocks = (t.backend.requests.at(-1)!.messages.at(-1) as { content: Array<{ text: string }> }).content.map((block) => block.text);
    expect(blocks.filter((text) => text.startsWith('[HakDoc]'))).toEqual([
      '[HakDoc] The user undid these file changes: Plan.md.',
      '[HakDoc] The user undid these file changes: Created.md.',
      '[HakDoc] The user undid the file changes of the previous turn: Plan.md.',
    ]);
  });

  it('reverts a move with its link rewrites as one change', async () => {
    await t.write('Notes/Source.md', 'see [[Target]]\n');
    await t.write('Notes/Target.md', '# Target\n\nself link [[Source]]\n');
    const sessionId = await t.session({ writeMode: 'auto' });
    const { turnId, events } = await autoTurn(sessionId, [{ name: 'move_path', input: { from: 'Notes/Target.md', to: 'Notes/Goal.md' } }]);
    const changeId = ofType(events, 'change.proposed')[0]!.change.id;
    expect(await t.read('Notes/Source.md')).toBe('see [[Goal]]\n');

    const result = await (await t.agent('POST', `/changes/${changeId}/undo`, {})).json();
    expect(result.conflicts).toEqual([]);
    expect([...result.restored].sort()).toEqual(['Notes/Source.md', 'Notes/Target.md']);
    expect(await t.read('Notes/Source.md')).toBe('see [[Target]]\n');
    expect(await t.read('Notes/Target.md')).toBe('# Target\n\nself link [[Source]]\n');
    expect(await t.exists('Notes/Goal.md')).toBe(false);
    // Everything is back, so the turn has nothing left that an undo would have to change.
    const whole = await (await t.agent('POST', `/turns/${turnId}/undo`, {})).json();
    expect(whole.conflicts).toEqual([]);
    expect(await t.read('Notes/Source.md')).toBe('see [[Target]]\n');
    expect(await t.exists('Notes/Target.md')).toBe(true);
    expect(await t.exists('Notes/Goal.md')).toBe(false);
  });

  it('keeps snapshots and change records for recent turns only', async () => {
    const sessionId = await t.session({ writeMode: 'auto' });
    const old = await autoTurn(sessionId, [{ name: 'write_note', input: { path: 'Old.md', content: 'old' } }]);
    const agentDir = path.join(t.dataDir, 'agent');
    expect(await fs.readdir(path.join(agentDir, 'snapshots'))).toEqual([old.turnId]);

    // Make that turn 40 days old with 50 newer turns after it.
    const session = await t.hakdoc.agent.service.store.load(sessionId);
    const first = session.meta.turns[0]!;
    first.startedAt -= 40 * 24 * 60 * 60 * 1000;
    first.finishedAt = first.startedAt + 1000;
    for (let i = 0; i < 50; i++) {
      session.meta.turns.push({ id: `t_filler${String(i).padStart(6, '0')}`, startedAt: Date.now(), finishedAt: Date.now(), reason: 'end_turn', firstSeq: 0, lastSeq: 0, changeIds: [], outputTokens: 0 });
    }
    const recent = await autoTurn(sessionId, [{ name: 'write_note', input: { path: 'Recent.md', content: 'recent' } }]);
    // The old turn's snapshot and change record are gone; the recent one's stay.
    expect(await fs.readdir(path.join(agentDir, 'snapshots'))).toEqual([recent.turnId]);
    expect(await fs.readdir(path.join(agentDir, 'changes'))).toHaveLength(1);
    const detail = await (await t.agent('GET', `/sessions/${sessionId}`)).json();
    expect(detail.turns[0]).toMatchObject({ id: old.turnId, pruned: true, undoable: false });
    expect(await t.read('Old.md')).toBe('old');
  });

  it('survives a restart: a turn applied before it can still be undone after', async () => {
    const sessionId = await t.session({ writeMode: 'auto' });
    const { turnId } = await autoTurn(sessionId, [
      { name: 'edit_note', input: { path: 'Plan.md', edits: [{ old_text: 'first item', new_text: 'FIRST' }] } },
    ]);
    const { dataDir, vaultDir } = t;
    await t.shutdown();
    // The same vault and data folders, a new server process.
    t = await startAgentServer({ dataDir, backend: new ScriptedBackend(), server: { vaultDir } });
    const result = await (await t.agent('POST', `/turns/${turnId}/undo`, {})).json();
    expect(result).toEqual({ restored: ['Plan.md'], conflicts: [] });
    expect(await fs.readFile(path.join(vaultDir, 'Plan.md'), 'utf8')).toBe('# Plan\n\n- [ ] first item\n- [ ] second item\n');
    await fs.rm(vaultDir, { recursive: true, force: true });
  });

  it('deleting a session removes its change records and snapshots', async () => {
    const sessionId = await t.session({ writeMode: 'auto' });
    await autoTurn(sessionId, [{ name: 'edit_note', input: { path: 'Plan.md', edits: [{ old_text: 'first item', new_text: 'FIRST' }] } }]);
    const agentDir = path.join(t.dataDir, 'agent');
    expect(await fs.readdir(path.join(agentDir, 'changes'))).toHaveLength(1);
    expect(await fs.readdir(path.join(agentDir, 'snapshots'))).toHaveLength(1);
    await t.agent('DELETE', `/sessions/${sessionId}`);
    expect(await fs.readdir(path.join(agentDir, 'changes'))).toEqual([]);
    expect(await fs.readdir(path.join(agentDir, 'snapshots'))).toEqual([]);
    // The note keeps the applied change: deleting the chat is not an undo.
    expect(await t.read('Plan.md')).toContain('FIRST');
  });
});
