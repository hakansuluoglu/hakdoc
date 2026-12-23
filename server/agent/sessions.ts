import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type {
  AgentEvent,
  AgentEventBody,
  Effort,
  FinishReason,
  ProviderId,
  SessionDetail,
  SessionSummary,
  TurnRecord,
  WriteMode,
} from '../../shared/agent/protocol.ts';
import { AgentError } from './errors.ts';
import { newId } from './changes.ts';

/** Sequence numbers are reserved in blocks, so a crash can never hand out one a client already saw. */
const SEQ_RESERVE = 4096;
const SESSION_ID = /^s_[A-Za-z0-9_-]{6,32}$/;
const IDLE_UNLOAD_MS = 10 * 60_000;

/** `sessions/<id>.json`: everything about a session except its messages and events. */
export interface SessionMeta {
  id: string;
  title: string;
  /** True once the user renamed it; until then the title follows the first message. */
  titleSet?: boolean;
  createdAt: number;
  updatedAt: number;
  model: string;
  effort: Effort;
  writeMode: WriteMode;
  /** `TOOLS_VERSION` when the session was created. */
  toolsVersion: number;
  /** Frozen: sent unchanged with every request of the session. */
  system: string;
  /** Frozen: the tool array exactly as sent. */
  tools: unknown[];
  turns: TurnRecord[];
  /** Every sequence number below this may have been handed out. */
  nextSeq: number;
  /** Set while a turn runs. Still set at start-up means the server died mid-turn. */
  activeTurn: string | null;
  /** Context size of the last model request (input plus cached input tokens). */
  lastContextTokens: number;
  /** Undos since the last turn, to tell the model about in the next user message. */
  pendingUndo: Array<{ kind: 'turn' | 'changes'; paths: string[] }>;
  /** `external`: the record of an outside agent's writes over MCP; never has a model turn. */
  kind?: 'external';
  /** External sessions: the outside agent's name, and the local day the session collects. */
  client?: string;
  day?: string;
  /** The provider the session was created for. Absent on older sessions: Claude. */
  provider?: ProviderId;
}

interface OpenBlock {
  turnId: string;
  kind: 'text' | 'thinking';
  text: string;
  /** Sequence number of the block's latest delta (or of its start). */
  lastSeq: number;
}

type Listener = (event: AgentEvent) => void;

/** A session whose messages and event log are in memory. */
export class LiveSession {
  readonly meta: SessionMeta;
  /** Raw Messages API params, append-only. */
  readonly messages: unknown[];
  /** The stored event log: every event except individual deltas, `seq` ascending. */
  readonly events: AgentEvent[];
  readonly openBlocks = new Map<string, OpenBlock>();
  readonly listeners = new Set<Listener>();
  /** Ends each open event stream of this session (the session was deleted). */
  readonly streamClosers = new Set<() => void>();
  /** Hash of each note as the model last saw it, for the changed-since-read check. In memory only. */
  readonly readHashes = new Map<string, string>();
  /** The turn in progress, if any. Owned by the service. */
  running: { turnId: string; abort: AbortController; done: Promise<void>; autoApprove: boolean } | null = null;
  /** An undo is rewriting files of this session: no turn may start and no second undo may run. */
  maintenance = false;
  persistedMessages: number;
  /** Next sequence number to hand out. */
  seq: number;
  lastUsed = Date.now();
  /** Serialises this session's file writes. */
  io: Promise<void> = Promise.resolve();

  constructor(meta: SessionMeta, messages: unknown[], events: AgentEvent[]) {
    this.meta = meta;
    this.messages = messages;
    this.events = events;
    this.persistedMessages = messages.length;
    const lastLogged = events.length > 0 ? (events[events.length - 1]?.seq ?? 0) : 0;
    this.seq = Math.max(meta.nextSeq, lastLogged + 1, 1);
  }

  get lastSeq(): number {
    return this.seq - 1;
  }

  latestTurn(): TurnRecord | undefined {
    return this.meta.turns[this.meta.turns.length - 1];
  }

  turn(turnId: string): TurnRecord | undefined {
    return this.meta.turns.find((turn) => turn.id === turnId);
  }
}

async function readJsonLines<T>(file: string): Promise<T[]> {
  let raw: Buffer;
  try {
    raw = await fs.readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const out: T[] = [];
  let offset = 0;
  let goodEnd = 0;
  while (offset < raw.length) {
    const newline = raw.indexOf(10, offset);
    if (newline === -1) break; // A line without its newline was cut off by a crash.
    const line = raw.subarray(offset, newline).toString('utf8');
    offset = newline + 1;
    if (line.trim() === '') {
      goodEnd = offset;
      continue;
    }
    try {
      out.push(JSON.parse(line) as T);
      goodEnd = offset;
    } catch {
      break;
    }
  }
  // Cut a torn tail off, so the next append starts on a clean line.
  if (goodEnd < raw.length) await fs.truncate(file, goodEnd);
  return out;
}

/** Rebuild the turn list from the event log, which is the record of what happened. */
export function turnsFromEvents(events: readonly AgentEvent[]): TurnRecord[] {
  const turns: TurnRecord[] = [];
  const byId = new Map<string, TurnRecord>();
  for (const event of events) {
    if (event.type === 'session.updated') continue;
    let turn = byId.get(event.turnId);
    if (event.type === 'turn.started') {
      turn = { id: event.turnId, startedAt: event.ts, firstSeq: event.seq, changeIds: [], outputTokens: 0 };
      byId.set(turn.id, turn);
      turns.push(turn);
      continue;
    }
    if (!turn) continue;
    switch (event.type) {
      case 'change.proposed':
        turn.changeIds.push(event.change.id);
        break;
      case 'usage':
        turn.outputTokens = event.turnOutputTokens;
        break;
      case 'turn.finished':
        turn.finishedAt = event.ts;
        turn.reason = event.reason;
        if (event.detail !== undefined) turn.detail = event.detail;
        turn.lastSeq = event.seq;
        turn.undoable = event.undoable;
        break;
      case 'turn.undone':
        if (event.conflicts.length === 0) {
          turn.undone = true;
          turn.undoable = false;
        }
        break;
      default:
        break;
    }
  }
  return turns;
}

/**
 * Sessions on disk and in memory: records, the append-only message and event logs, sequence
 * numbers and the fan-out to connected clients.
 *
 * Layout under `<agentDir>/sessions/`: `<id>.json` (metadata, rewritten atomically),
 * `<id>.messages.jsonl` and `<id>.events.jsonl` (one JSON value per line, only ever appended to).
 */
export class SessionStore {
  private readonly dir: string;
  private readonly metas = new Map<string, SessionMeta>();
  private readonly live = new Map<string, LiveSession>();
  private readonly loading = new Map<string, Promise<LiveSession>>();
  private readonly turnOwners = new Map<string, string>();
  private sweeper: NodeJS.Timeout | null = null;

  constructor(agentDir: string) {
    this.dir = path.join(agentDir, 'sessions');
  }

  /** Reads every session record. Returns the sessions whose last turn never finished. */
  async init(): Promise<string[]> {
    const interrupted: string[] = [];
    let names: string[] = [];
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return interrupted;
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try {
        const meta = JSON.parse(await fs.readFile(path.join(this.dir, name), 'utf8')) as SessionMeta;
        if (!SESSION_ID.test(meta.id) || `${meta.id}.json` !== name) continue;
        meta.pendingUndo ??= [];
        meta.turns ??= [];
        this.metas.set(meta.id, meta);
        for (const turn of meta.turns) this.turnOwners.set(turn.id, meta.id);
        if (meta.activeTurn) interrupted.push(meta.id);
      } catch {
        console.warn(`[hakdoc] agent session record ${name} is unreadable and was skipped`);
      }
    }
    this.sweeper = setInterval(() => this.unloadIdle(), 60_000);
    this.sweeper.unref();
    return interrupted;
  }

  close(): void {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
  }

  /** Waits until every queued write of every loaded session is on disk. */
  async flush(): Promise<void> {
    await Promise.all([...this.live.values()].map((session) => session.io.catch(() => undefined)));
  }

  // --------------------------------------------------------------- queries

  has(id: string): boolean {
    return this.metas.has(id);
  }

  meta(id: string): SessionMeta {
    const meta = SESSION_ID.test(id) ? this.metas.get(id) : undefined;
    if (!meta) throw new AgentError('ENOENT', 'no such session');
    return meta;
  }

  sessionOfTurn(turnId: string): string | undefined {
    return this.turnOwners.get(turnId);
  }

  isRunning(id: string): boolean {
    return this.live.get(id)?.running != null;
  }

  runningCount(): number {
    let count = 0;
    for (const session of this.live.values()) if (session.running) count++;
    return count;
  }

  runningSessions(): LiveSession[] {
    return [...this.live.values()].filter((session) => session.running);
  }

  summary(meta: SessionMeta, toolsVersion: number): SessionSummary {
    return {
      id: meta.id,
      title: meta.title,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      model: meta.model,
      running: this.isRunning(meta.id),
      // An external session has no conversation to continue, so "archived" does not apply to it.
      archived: meta.kind !== 'external' && meta.toolsVersion !== toolsVersion,
      ...(meta.kind === 'external' ? { kind: 'external' as const, ...(meta.client ? { client: meta.client } : {}) } : {}),
      ...(meta.provider ? { provider: meta.provider } : {}),
    };
  }

  detail(meta: SessionMeta, toolsVersion: number): SessionDetail {
    const live = this.live.get(meta.id);
    return {
      ...this.summary(meta, toolsVersion),
      provider: meta.provider ?? 'anthropic',
      effort: meta.effort,
      writeMode: meta.writeMode,
      lastSeq: (live ? live.seq : meta.nextSeq) - 1,
    };
  }

  /** Every session record, in no particular order. */
  allMetas(): SessionMeta[] {
    return [...this.metas.values()];
  }

  /** Newest first. */
  list(toolsVersion: number): SessionSummary[] {
    return [...this.metas.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((meta) => this.summary(meta, toolsVersion));
  }

  // ------------------------------------------------------------- lifecycle

  async create(
    init: Pick<SessionMeta, 'model' | 'effort' | 'writeMode' | 'toolsVersion' | 'system' | 'tools'> &
      Partial<Pick<SessionMeta, 'title' | 'titleSet' | 'kind' | 'client' | 'day' | 'provider'>>,
  ): Promise<LiveSession> {
    const now = Date.now();
    const meta: SessionMeta = {
      id: 's_' + randomBytes(9).toString('base64url'),
      title: 'New chat',
      createdAt: now,
      updatedAt: now,
      ...init,
      turns: [],
      nextSeq: 1,
      activeTurn: null,
      lastContextTokens: 0,
      pendingUndo: [],
    };
    const session = new LiveSession(meta, [], []);
    this.metas.set(meta.id, meta);
    this.live.set(meta.id, session);
    await this.saveMeta(session);
    return session;
  }

  /** The session with its messages and events in memory, reading them from disk on first use. */
  async load(id: string): Promise<LiveSession> {
    const meta = this.meta(id);
    const loaded = this.live.get(id);
    if (loaded) {
      loaded.lastUsed = Date.now();
      return loaded;
    }
    let pending = this.loading.get(id);
    if (!pending) {
      pending = (async () => {
        const messages = await readJsonLines<unknown>(this.file(id, 'messages.jsonl'));
        const events = await readJsonLines<AgentEvent>(this.file(id, 'events.jsonl'));
        const session = new LiveSession(meta, messages, events);
        this.live.set(id, session);
        return session;
      })().finally(() => this.loading.delete(id));
      this.loading.set(id, pending);
    }
    return pending;
  }

  async delete(id: string): Promise<void> {
    this.meta(id);
    const session = this.live.get(id);
    if (session) {
      await session.io.catch(() => undefined);
      // Connected clients are cut off; when they reconnect they learn that the session is gone.
      for (const close of [...session.streamClosers]) close();
      session.listeners.clear();
    }
    for (const [turnId, owner] of this.turnOwners) if (owner === id) this.turnOwners.delete(turnId);
    this.live.delete(id);
    this.metas.delete(id);
    for (const suffix of ['json', 'messages.jsonl', 'events.jsonl']) {
      await fs.rm(this.file(id, suffix), { force: true });
    }
  }

  // ---------------------------------------------------------------- writes

  private file(id: string, suffix: string): string {
    return path.join(this.dir, `${id}.${suffix}`);
  }

  private enqueue(session: LiveSession, task: () => Promise<void>): Promise<void> {
    const next = session.io.catch(() => undefined).then(task);
    session.io = next;
    return next;
  }

  saveMeta(session: LiveSession): Promise<void> {
    const { meta } = session;
    return this.enqueue(session, async () => {
      // While a turn runs the stored number is a reservation ahead of what was handed out.
      if (meta.activeTurn === null) meta.nextSeq = session.seq;
      const file = this.file(meta.id, 'json');
      const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
      await fs.writeFile(temp, JSON.stringify(meta), { mode: 0o600 });
      await fs.rename(temp, file);
    });
  }

  /** Append the messages that are not on disk yet. Called after every mutation of `messages`. */
  persistMessages(session: LiveSession): Promise<void> {
    const from = session.persistedMessages;
    const pending = session.messages.slice(from);
    if (pending.length === 0) return session.io;
    session.persistedMessages = session.messages.length;
    const lines = pending.map((message) => JSON.stringify(message) + '\n').join('');
    return this.enqueue(session, () => fs.appendFile(this.file(session.meta.id, 'messages.jsonl'), lines, { mode: 0o600 }));
  }

  registerTurn(session: LiveSession, turn: TurnRecord): void {
    session.meta.turns.push(turn);
    this.turnOwners.set(turn.id, session.meta.id);
  }

  newTurnId(): string {
    return newId('t_');
  }

  // ---------------------------------------------------------------- events

  /**
   * Stamp an event with the next sequence number, store it and hand it to every connected client.
   * Deltas are not stored one by one: when their block closes, the log gets one `block.delta` with
   * the whole text and the sequence number of the block's last delta.
   */
  emit(session: LiveSession, turnId: string | null, body: AgentEventBody): AgentEvent {
    const seq = session.seq++;
    if (seq >= session.meta.nextSeq && session.meta.activeTurn !== null) {
      session.meta.nextSeq = seq + SEQ_RESERVE;
      void this.saveMeta(session).catch(() => undefined);
    }
    const event = { seq, ts: Date.now(), ...(turnId === null ? {} : { turnId }), ...body } as AgentEvent;
    const toStore: AgentEvent[] = [];

    if (event.type === 'block.start') {
      session.openBlocks.set(event.blockId, { turnId: event.turnId, kind: event.kind, text: '', lastSeq: seq });
      toStore.push(event);
    } else if (event.type === 'block.delta') {
      const block = session.openBlocks.get(event.blockId);
      if (block) {
        block.text += event.text;
        block.lastSeq = seq;
      }
    } else if (event.type === 'block.stop') {
      const block = session.openBlocks.get(event.blockId);
      session.openBlocks.delete(event.blockId);
      if (block && block.text !== '') {
        toStore.push({ seq: block.lastSeq, ts: event.ts, turnId: block.turnId, type: 'block.delta', blockId: event.blockId, text: block.text, full: true });
      }
      toStore.push(event);
    } else {
      if (event.type === 'turn.retrying') {
        // That iteration is issued again and reuses its block ids.
        for (const blockId of [...session.openBlocks.keys()]) {
          if (blockId.startsWith(`${event.iteration}.`)) session.openBlocks.delete(blockId);
        }
      } else if (event.type === 'turn.finished') {
        session.openBlocks.clear();
      }
      toStore.push(event);
    }

    if (toStore.length > 0) {
      session.events.push(...toStore);
      const lines = toStore.map((stored) => JSON.stringify(stored) + '\n').join('');
      void this.enqueue(session, () => fs.appendFile(this.file(session.meta.id, 'events.jsonl'), lines, { mode: 0o600 })).catch((error) => {
        console.warn('[hakdoc] agent event log write failed:', (error as NodeJS.ErrnoException).code ?? 'error');
      });
    }
    session.meta.updatedAt = event.ts;
    session.lastUsed = event.ts;
    for (const listener of [...session.listeners]) listener(event);
    return event;
  }

  /**
   * Replay the stored events after `after`, bring any block that is still streaming up to date,
   * then deliver live events. Runs without yielding, so nothing can slip between replay and live.
   */
  subscribe(session: LiveSession, after: number, send: Listener): () => void {
    session.lastUsed = Date.now();
    for (const event of session.events) {
      if (event.seq > after) send(event);
    }
    for (const [blockId, block] of session.openBlocks) {
      if (block.text !== '' && block.lastSeq > after) {
        send({ seq: block.lastSeq, ts: Date.now(), turnId: block.turnId, type: 'block.delta', blockId, text: block.text, full: true });
      }
    }
    session.listeners.add(send);
    return () => {
      session.listeners.delete(send);
      session.lastUsed = Date.now();
    };
  }

  /** Close a turn that was left open by a crash: the log is complete again and says what happened. */
  finishInterruptedTurn(session: LiveSession, turnId: string, reason: FinishReason, detail: string, undoable: boolean): void {
    const turn = session.turn(turnId);
    const event = this.emit(session, turnId, {
      type: 'turn.finished',
      reason,
      detail,
      changeIds: turn?.changeIds ?? [],
      undoable,
    });
    if (turn) {
      turn.finishedAt = event.ts;
      turn.reason = reason;
      turn.detail = detail;
      turn.lastSeq = event.seq;
      turn.undoable = undoable;
    }
  }

  private unloadIdle(): void {
    const now = Date.now();
    for (const [id, session] of this.live) {
      if (session.running || session.listeners.size > 0) continue;
      if (now - session.lastUsed > IDLE_UNLOAD_MS) {
        // The read-hash memory goes with it; the next overwrite then simply is not checked against it.
        void session.io.catch(() => undefined).then(() => {
          if (!session.running && session.listeners.size === 0) this.live.delete(id);
        });
      }
    }
  }
}
