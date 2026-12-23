import { afterEach, describe, expect, it } from 'vitest';
import { localIsoTime } from './composer';
import { AgentStore, toFailure } from './store';
import { configuredStatus, FakeAgentApi, FakeApiError, makeChange, settle } from './testing';

const stores: AgentStore[] = [];
function create(setup: (api: FakeAgentApi) => void = () => {}) {
  const api = new FakeAgentApi();
  setup(api);
  const store = new AgentStore(api);
  stores.push(store);
  let notified = 0;
  store.subscribe(() => notified++);
  return { api, store, notified: () => notified };
}

afterEach(() => {
  for (const store of stores.splice(0)) store.dispose();
});

describe('AgentStore', () => {
  it('loads the status once for concurrent callers and knows when the agent is usable', async () => {
    const { api, store } = create();
    expect(store.statusState).toBe('idle');
    const both = Promise.all([store.refreshStatus(), store.refreshStatus()]);
    expect(store.statusState).toBe('loading');
    await both;
    expect(api.called('status')).toHaveLength(1);
    expect(store.statusState).toBe('ready');
    expect(store.configured).toBe(false);
    api.statusValue = configuredStatus();
    await store.refreshStatus();
    expect(store.configured).toBe(true);
    api.statusValue = configuredStatus({ storage: 'unavailable' });
    await store.refreshStatus();
    expect(store.configured).toBe(false);
  });

  it('keeps the last known status when a later read fails', async () => {
    const { api, store } = create((fake) => (fake.statusValue = configuredStatus()));
    await store.refreshStatus();
    api.failures.set('status', new FakeApiError('EOFFLINE', 'server unreachable', 0));
    await store.refreshStatus();
    expect(store.statusState).toBe('ready');
    expect(store.configured).toBe(true);
    expect(store.statusFailure).toEqual({ code: 'EOFFLINE', message: 'server unreachable' });
  });

  it('separates chats from the records of outside agents', async () => {
    const { store } = create((api) => {
      api.addSession({ id: 's_a', title: 'A chat' });
      api.addSession({ id: 's_x', title: 'claude-code · today', kind: 'external', client: 'claude-code' });
    });
    await store.refreshSessions();
    expect(store.chats.map((session) => session.id)).toEqual(['s_a']);
    expect(store.externalSessions.map((session) => session.id)).toEqual(['s_x']);
  });

  it('follows a session: replays its history, then stays live, and shares one stream between views', async () => {
    const { api, store } = create((fake) => {
      const session = fake.addSession({ id: 's_1' });
      const turnId = fake.startTurn(session.id, 'hello');
      fake.text(session.id, turnId, '1.0', ['Hi ', 'there']);
    });
    const follower = store.follower('s_1').retain();
    expect(store.follower('s_1').retain()).toBe(follower);
    expect(follower.caughtUp).toBe(false);
    await settle();
    expect(api.openStreams('s_1')).toHaveLength(1);
    expect(follower.caughtUp).toBe(true);
    expect(follower.running).toBe(true);
    expect(follower.transcript.turns[0]!.items[0]).toMatchObject({ kind: 'text', text: 'Hi there', open: false });
    const turnId = follower.transcript.turns[0]!.id;
    api.finishTurn('s_1', turnId);
    expect(follower.running).toBe(false);
    // One view lets go: the stream stays for the other.
    follower.release();
    await settle(1100);
    expect(api.openStreams('s_1')).toHaveLength(1);
    follower.release();
    await settle(1100);
    expect(api.openStreams('s_1')).toHaveLength(0);
  });

  it('asks only for what it does not have yet when it has to reconnect', async () => {
    const { api, store } = create((fake) => {
      const session = fake.addSession({ id: 's_1' });
      fake.finishTurn(session.id, fake.startTurn(session.id, 'one'));
    });
    const follower = store.follower('s_1').retain();
    await settle();
    expect(follower.transcript.lastSeq).toBe(2);
    store.dropFollower(follower);
    const again = store.follower('s_1').retain();
    await settle();
    expect(api.called('events')).toEqual([
      ['s_1', 0],
      ['s_1', 0],
    ]);
    expect(again.transcript.turns).toHaveLength(1);
  });

  it('picks up a change that is waiting when the session record is re-read', async () => {
    const { api, store } = create((fake) => {
      fake.addSession({ id: 's_1' });
      fake.changes.set('c_9', makeChange({ id: 'c_9', turnId: 't_1', sessionId: 's_1' }));
    });
    const follower = store.follower('s_1').retain();
    await settle();
    expect(follower.transcript.changes.get('c_9')?.status).toBe('pending');
    expect(api.called('session')).toEqual([['s_1']]);
  });

  it('reports a session that no longer exists', async () => {
    const { store } = create();
    const follower = store.follower('s_missing').retain();
    await settle();
    expect(follower.failure?.code).toBe('ENOENT');
    expect(follower.streamState).toBe('closed');
  });

  it('applies session changes that arrive as events and re-reads the list', async () => {
    const { api, store } = create((fake) => fake.addSession({ id: 's_1', title: 'Old title' }));
    const follower = store.follower('s_1').retain();
    await settle();
    api.emit('s_1', { type: 'session.updated', title: 'New title', writeMode: 'auto' });
    expect(follower.detail).toMatchObject({ title: 'New title', writeMode: 'auto' });
    expect(follower.writeMode).toBe('auto');
    const before = api.called('sessions').length;
    await settle(500);
    expect(api.called('sessions').length).toBe(before + 1);
  });

  it('creates, renames, changes and deletes sessions', async () => {
    const { api, store } = create();
    const follower = await store.createSession({ writeMode: 'auto' });
    expect(store.sessions.map((session) => session.id)).toEqual([follower.id]);
    expect(follower.caughtUp).toBe(true);
    follower.retain();
    await store.renameSession(follower.id, 'Renamed');
    await store.setWriteMode(follower.id, 'ask');
    expect(follower.detail).toMatchObject({ title: 'Renamed', writeMode: 'ask' });
    expect(store.sessions[0]).toMatchObject({ title: 'Renamed' });
    await store.deleteSession(follower.id);
    expect(store.sessions).toEqual([]);
    expect(api.openStreams(follower.id)).toHaveLength(0);
  });

  it('stops notifying and closes every stream when it is disposed', async () => {
    const { api, store, notified } = create((fake) => fake.addSession({ id: 's_1' }));
    store.follower('s_1').retain();
    await settle();
    store.dispose();
    const count = notified();
    api.emit('s_1', { type: 'session.updated', title: 'late' });
    store.notify();
    expect(notified()).toBe(count);
    expect(api.openStreams('s_1')).toHaveLength(0);
  });
});

describe('helpers', () => {
  it('turns any thrown value into a code and a message', () => {
    expect(toFailure(new FakeApiError('EAGENT_BUSY', 'busy'))).toEqual({ code: 'EAGENT_BUSY', message: 'busy' });
    expect(toFailure(new Error('plain'))).toEqual({ code: null, message: 'plain' });
    expect(toFailure('text')).toEqual({ code: null, message: 'text' });
  });

  it('writes local time with the UTC offset', () => {
    const date = new Date(2026, 11, 23, 10, 15, 0);
    const text = localIsoTime(date);
    expect(text).toMatch(/^2026-12-23T10:15:00[+-]\d{2}:\d{2}$/);
    // Parses back to the same instant.
    expect(new Date(text).getTime()).toBe(date.getTime());
  });
});
