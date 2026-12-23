import moment from 'moment';
import type { TurnRecord } from '../../shared/agent/protocol.ts';
import { VaultError } from '../vault/paths.ts';
import type { VaultFs } from '../vault/vault-fs.ts';
import { newId, type ChangeStore } from './changes.ts';
import type { AgentConfig } from './config.ts';
import { ToolFailure } from './errors.ts';
import type { LiveSession, SessionMeta, SessionStore } from './sessions.ts';
import { rememberWrites, STALE_MESSAGE, type ToolChange, type ToolContext } from './tools/common.ts';
import type { AgentPaths } from './tools/paths.ts';
import { isToolName, TOOLS_VERSION, validateCall, type ToolName } from './tools/registry.ts';
import type { VaultIndex } from './vault-index.ts';

/** Tools that change the vault. An outside agent in read-only mode is not offered these. */
export const WRITE_TOOLS: ReadonlySet<ToolName> = new Set(['write_note', 'edit_note', 'append_to_note', 'append_to_daily_note', 'move_path']);

/**
 * How much the outside-agent path may keep. A looping client must not be able to fill the disk:
 * when a cap is reached the oldest records go, never the notes.
 */
export const EXTERNAL_LIMITS = {
  /** Writes recorded in one external session before a new one is started. */
  turnsPerSession: 200,
  /** External sessions kept; beyond this the oldest is removed from the list with its undo data. */
  sessions: 30,
  /** Writes that stay undoable, counted over all external sessions. */
  undoableTurns: 500,
  /** Bytes of undo data (change records and snapshots) kept for external writes. */
  snapshotBytes: 256 * 1024 * 1024,
  /** Clients whose "what did it last read" memory is kept, and notes remembered per client. */
  clients: 16,
  pathsPerClient: 5_000,
};

export interface ExternalToolResult {
  content: string;
  isError: boolean;
}

interface Deps {
  config: AgentConfig;
  store: SessionStore;
  changes: ChangeStore;
  vault: VaultFs;
  paths: AgentPaths;
  index: VaultIndex;
  /** Long strings in a tool input are left out of the event log. */
  redactInput(value: unknown): unknown;
}

/** A short, safe label for an outside agent, from whatever it said about itself. */
export function clientLabel(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.replace(/[^\p{L}\p{N} ._/-]/gu, '').trim().slice(0, 40) : '';
  return text || 'External agent';
}

/**
 * The vault as an outside agent sees it (the MCP endpoint): the same tools, validators and path
 * rules as the built-in agent, without a model loop and without anyone to approve a change.
 *
 * So every write is treated like an auto-mode write: recorded as a change with its diff, snapshotted
 * and applied through the vault layer. Each write is one "turn" of an external session, which the
 * agent API lists like any other, and which the existing undo reverts.
 */
export class ExternalAccess {
  private readonly deps: Deps;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private readonly readHashes = new Map<string, Map<string, string>>();

  constructor(deps: Deps) {
    this.deps = deps;
  }

  /**
   * Run `task` alone. The change store keeps one manifest per turn and assumes one writer at a
   * time; a model turn guarantees that by itself, concurrent requests of an outside agent do not.
   * Undo takes the same lock.
   */
  exclusive<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Stop taking writes and wait for those already accepted, so a shutdown never cuts a write in half. */
  async close(): Promise<void> {
    this.closed = true;
    await this.exclusive(async () => undefined);
  }

  /** Run one tool call for an outside agent. Every failure is a result for the caller's model; nothing is thrown. */
  async callTool(client: string, name: string, input: unknown, options: { writes: boolean; signal: AbortSignal }): Promise<ExternalToolResult> {
    if (!isToolName(name)) return { content: `There is no tool named "${name.slice(0, 60)}".`, isError: true };
    const isWrite = WRITE_TOOLS.has(name);
    if (isWrite && !options.writes) return { content: 'This server is read-only for outside agents; nothing was changed.', isError: true };
    const validated = validateCall(name, input);
    if (!validated.ok) return { content: `Invalid arguments for ${name}: ${validated.reason}`, isError: true };
    // Built in the background; the tools that need the index wait for it themselves.
    void this.deps.index.ready().catch(() => undefined);

    const ctx: ToolContext = {
      vault: this.deps.vault,
      paths: this.deps.paths,
      index: this.deps.index,
      readHashes: this.memoryOf(client),
      // The server's own clock: an outside agent does not report the user's. The daily-note tool
      // therefore takes the date from the caller on this path.
      localTime: moment().format(),
      signal: options.signal,
    };
    const fail = (error: unknown): ExternalToolResult => {
      if (error instanceof ToolFailure) return { content: error.message, isError: true };
      if (error instanceof VaultError) return { content: `The vault refused this operation (${error.code}).`, isError: true };
      console.error(`[hakdoc] external tool ${name} failed:`, (error as NodeJS.ErrnoException).code ?? (error as Error).name);
      return { content: 'The tool failed unexpectedly. Nothing was changed.', isError: true };
    };

    if (!isWrite) {
      try {
        const outcome = await validated.run(ctx);
        return outcome.kind === 'output' ? { content: outcome.content, isError: false } : { content: 'The tool failed unexpectedly. Nothing was changed.', isError: true };
      } catch (error) {
        return fail(error);
      }
    }
    // A write is never applied without its snapshot: no storage, no writes.
    if (this.deps.config.storage !== 'ok') {
      return { content: 'Writes are unavailable: the server has no storage for undo data. Nothing was changed.', isError: true };
    }
    // A write that was accepted runs to its end, also during a shutdown; one that arrives after is refused.
    if (this.closed) return { content: 'The server is shutting down. Nothing was changed; try again in a moment.', isError: true };
    return this.exclusive(async () => {
      try {
        // Planned inside the lock, so the base it reads is the state the previous write left.
        const plan = await validated.run(ctx);
        if (plan.kind !== 'change') return { content: plan.content, isError: false };
        return await this.applyWrite(client, name, validated.input, plan, ctx.readHashes);
      } catch (error) {
        return fail(error);
      }
    });
  }

  private memoryOf(client: string): Map<string, string> {
    let memory = this.readHashes.get(client);
    if (!memory) {
      memory = new Map();
      this.readHashes.set(client, memory);
      if (this.readHashes.size > EXTERNAL_LIMITS.clients) {
        const oldest = this.readHashes.keys().next().value;
        if (oldest !== undefined) this.readHashes.delete(oldest);
      }
    } else if (memory.size > EXTERNAL_LIMITS.pathsPerClient) {
      // Forgetting only loosens the check for those notes to what a first-time writer gets.
      for (const key of [...memory.keys()].slice(0, memory.size - EXTERNAL_LIMITS.pathsPerClient)) memory.delete(key);
    }
    return memory;
  }

  /** The external session that collects this client's writes of today, created when needed. */
  private async sessionFor(client: string): Promise<LiveSession> {
    const day = moment().format('YYYY-MM-DD');
    const current = this.deps.store
      .allMetas()
      .filter((meta) => meta.kind === 'external' && meta.client === client && meta.day === day && meta.turns.length < EXTERNAL_LIMITS.turnsPerSession)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (current) return this.deps.store.load(current.id);
    return this.deps.store.create({
      kind: 'external',
      client,
      day,
      title: `${client} · ${day}`,
      titleSet: true,
      model: 'external',
      effort: 'medium',
      writeMode: 'auto',
      toolsVersion: TOOLS_VERSION,
      system: '',
      tools: [],
    });
  }

  private async applyWrite(client: string, tool: ToolName, input: unknown, plan: ToolChange, memory: Map<string, string>): Promise<ExternalToolResult> {
    const { store, changes } = this.deps;
    const session = await this.sessionFor(client);
    const { meta } = session;
    const turnId = store.newTurnId();
    const callId = newId('mcp_');
    const turn: TurnRecord = { id: turnId, startedAt: Date.now(), firstSeq: session.seq, changeIds: [], outputTokens: 0 };
    // The turn is on disk, marked as in progress, before anything is applied: if the process dies
    // in the middle, start-up recovery finds it, closes it and keeps the write undoable.
    store.registerTurn(session, turn);
    meta.activeTurn = turnId;
    await store.saveMeta(session);
    const emit: typeof store.emit = (target, id, body) => store.emit(target, id, body);

    const started = emit(session, turnId, { type: 'turn.started', userText: '', context: {}, model: 'external', writeMode: 'auto', external: { client } });
    turn.firstSeq = started.seq;
    let result: ExternalToolResult = { content: 'The change could not be recorded. Nothing was changed.', isError: true };
    try {
      emit(session, turnId, { type: 'tool.started', callId, name: tool, iteration: 1 });
      emit(session, turnId, { type: 'tool.input', callId, name: tool, input: this.deps.redactInput(input) });

      const change = await changes.propose({ sessionId: meta.id, turnId, callId, tool, summary: plan.summary, files: plan.files });
      turn.changeIds.push(change.id);
      emit(session, turnId, { type: 'change.proposed', change });
      // The origin tells every open client that this write did not come from one of them.
      const outcome = await changes.apply(change.id, `mcp:${turnId}`).catch((error: unknown) => {
        const code = error instanceof VaultError ? error.code : ((error as NodeJS.ErrnoException).code ?? 'EIO');
        return { status: 'failed' as const, error: `Could not write ${change.files[0]?.path ?? ''}: ${code}` };
      });

      if (outcome.status === 'applied') {
        emit(session, turnId, {
          type: 'change.applied',
          changeId: change.id,
          files: change.files.map((file) => ({ op: file.op, path: file.path, ...(file.fromPath === undefined ? {} : { fromPath: file.fromPath }) })),
        });
        rememberWrites(memory, tool, change);
        result = { content: JSON.stringify(plan.result(change.id)), isError: false };
      } else {
        emit(session, turnId, { type: 'change.failed', changeId: change.id, status: outcome.status, error: outcome.error });
        result = { content: outcome.status === 'stale' ? STALE_MESSAGE : outcome.error, isError: true };
      }
      emit(session, turnId, { type: 'tool.finished', callId, ok: !result.isError, summary: change.summary, changeId: change.id });
      // Before and after text in the change record, plus the snapshot of what was replaced.
      turn.snapshotBytes = plan.files.reduce((sum, file) => sum + (file.before?.length ?? 0) * 2 + Buffer.byteLength(file.after ?? '', 'utf8'), 0);
    } finally {
      // Whatever happened above, the turn ends: a record that never finishes would look like work in progress for ever.
      const undoable = await changes.hasSnapshot(turnId).catch(() => false);
      const finished = emit(session, turnId, { type: 'turn.finished', reason: 'end_turn', changeIds: turn.changeIds, undoable });
      turn.finishedAt = finished.ts;
      turn.reason = 'end_turn';
      turn.lastSeq = finished.seq;
      turn.undoable = undoable;
      meta.activeTurn = null;
      await store.saveMeta(session).catch((error: unknown) => {
        console.warn('[hakdoc] external change record could not be saved:', (error as NodeJS.ErrnoException).code ?? (error as Error).name);
      });
    }
    await this.enforceCaps().catch((error: unknown) => {
      console.warn('[hakdoc] external change retention failed:', (error as NodeJS.ErrnoException).code ?? (error as Error).name);
    });
    return result;
  }

  /** Drop the oldest external records once a cap is reached. The notes themselves are never touched. */
  private async enforceCaps(): Promise<void> {
    const { store, changes } = this.deps;
    const externals = (): SessionMeta[] => store.allMetas().filter((meta) => meta.kind === 'external');

    const sessions = externals().sort((a, b) => a.createdAt - b.createdAt);
    for (const meta of sessions.slice(0, Math.max(0, sessions.length - EXTERNAL_LIMITS.sessions))) {
      const turnIds = meta.turns.map((turn) => turn.id);
      const changeIds = meta.turns.flatMap((turn) => turn.changeIds);
      await store.delete(meta.id);
      await changes.discard(turnIds, changeIds);
    }

    const turns = externals()
      .flatMap((meta) => meta.turns.filter((turn) => !turn.pruned).map((turn) => ({ meta, turn })))
      .sort((a, b) => a.turn.startedAt - b.turn.startedAt);
    let bytes = turns.reduce((sum, item) => sum + (item.turn.snapshotBytes ?? 0), 0);
    const touched = new Set<SessionMeta>();
    while (turns.length > EXTERNAL_LIMITS.undoableTurns || (bytes > EXTERNAL_LIMITS.snapshotBytes && turns.length > 1)) {
      const oldest = turns.shift();
      if (!oldest) break;
      await changes.discard([oldest.turn.id], oldest.turn.changeIds);
      oldest.turn.pruned = true;
      oldest.turn.undoable = false;
      bytes -= oldest.turn.snapshotBytes ?? 0;
      touched.add(oldest.meta);
    }
    for (const meta of touched) await store.saveMeta(await store.load(meta.id));
  }
}
