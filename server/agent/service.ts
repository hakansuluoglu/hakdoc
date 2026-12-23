import moment from 'moment';
import { z } from 'zod';
import type {
  AgentSettings,
  Change,
  ChangeContents,
  DecisionResult,
  FinishReason,
  LoggedTurnContext,
  ProviderId,
  SessionDetail,
  SessionSummary,
  TurnRecord,
  UndoResult,
  VerifyResult,
} from '../../shared/agent/protocol.ts';
import { VaultError } from '../vault/paths.ts';
import type { VaultFs } from '../vault/vault-fs.ts';
import type { VaultWatcher } from '../vault/watcher.ts';
import { AnthropicBackend, type ModelBackend } from './backend.ts';
import { OpenAICompatBackend } from './openai-backend.ts';
import { ChangeStore, sha256, type ApplyOutcome } from './changes.ts';
import { AgentConfig, type AgentRuntimeOptions } from './config.ts';
import { AgentError, ToolFailure } from './errors.ts';
import { ExternalAccess } from './external.ts';
import { runTurn, type ToolCall, type ToolCallResult } from './loop.ts';
import {
  buildContextBlock,
  buildSystemPrompt,
  commandNeedsText,
  expandCommand,
  isKnownCommand,
  noteBlock,
  selectionBlock,
  undoNote,
} from './prompt.ts';
import { LiveSession, SessionStore, turnsFromEvents } from './sessions.ts';
import { rememberWrites, STALE_MESSAGE, type ToolChange, type ToolContext } from './tools/common.ts';
import { AgentPaths } from './tools/paths.ts';
import { AGENT_TOOLS, isToolName, TOOLS_VERSION, validateCall } from './tools/registry.ts';
import { VaultIndex } from './vault-index.ts';

const MAX_TURN_TEXT = 20_000;
const MAX_SELECTION_CHARS = 20_000;
const MAX_MENTION_BYTES = 20_000;
const MAX_MENTIONS_TOTAL_BYTES = 60_000;
const MAX_MENTIONS = 20;
const RETAINED_TURNS = 50;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const OMIT_INPUT_STRINGS_OVER = 2_000;
const INTERRUPTED_TOOL_RESULT =
  'The server restarted before this call finished. If it was a write, its outcome is unknown: check the file before trying again.';

const turnRequestSchema = z.object({
  text: z.string().max(MAX_TURN_TEXT).optional(),
  command: z.string().max(40).nullable().optional(),
  context: z
    .object({
      activeFile: z.string().max(4_000).nullable().optional(),
      selection: z
        .object({
          path: z.string().max(4_000),
          fromLine: z.number().int().min(1).optional(),
          toLine: z.number().int().min(1).optional(),
          text: z.string().max(1_000_000),
        })
        .nullable()
        .optional(),
      mentions: z.array(z.string().max(4_000)).max(MAX_MENTIONS).nullable().optional(),
      localTime: z.string().max(40).nullable().optional(),
      timeZone: z
        .string()
        .regex(/^[A-Za-z0-9_+\-/]{1,64}$/)
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
});

/** The same shape the settings accept for a model id. */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;

const sessionOptionsSchema = z.object({
  provider: z.enum(['anthropic', 'openai']).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  model: z.string().max(128).optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  writeMode: z.enum(['ask', 'auto']).optional(),
});

const decisionSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  applyToTurn: z.boolean().optional(),
  note: z.string().max(2_000).optional(),
});

interface Decision {
  approve: boolean;
  by: 'user' | 'timeout' | 'cancel';
  note?: string;
  applyToTurn?: boolean;
  /** Tells the HTTP caller that decided what became of the change. */
  respond?: (result: DecisionResult) => void;
}

interface PendingDecision {
  sessionId: string;
  settle(decision: Decision): void;
}

interface PreparedTurn {
  userText: string;
  command?: string;
  blocks: Array<{ type: 'text'; text: string }>;
  logged: LoggedTurnContext;
  localTime: string;
}

function invalid(error: z.ZodError): AgentError {
  const issue = error.issues[0];
  return new AgentError('EINVAL', issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'invalid request');
}

/** Long strings in a tool input are left out of the event log; the diff carries the content. */
export function redactInput(value: unknown): unknown {
  if (typeof value === 'string') return value.length > OMIT_INPUT_STRINGS_OVER ? { $omitted: value.length } : value;
  if (Array.isArray(value)) return value.map(redactInput);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactInput(item)]));
  }
  return value;
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + '…' : text;
}

function danglingToolUses(messages: readonly unknown[]): string[] {
  const last = messages[messages.length - 1] as { role?: unknown; content?: unknown } | undefined;
  if (!last || last.role !== 'assistant' || !Array.isArray(last.content)) return [];
  return last.content
    .filter((block): block is { type: 'tool_use'; id: string } => (block as { type?: unknown })?.type === 'tool_use' && typeof (block as { id?: unknown }).id === 'string')
    .map((block) => block.id);
}

/**
 * The built-in agent: sessions that run on the server next to the vault, driven from any device.
 * A turn keeps running whether or not a client is connected; clients follow the session's event log.
 */
export class AgentService {
  readonly config: AgentConfig;
  readonly store: SessionStore;
  readonly changes: ChangeStore;
  readonly index: VaultIndex;
  readonly paths: AgentPaths;
  /** The vault for outside agents (the MCP endpoint): same tools and rules, no model loop. */
  readonly external: ExternalAccess;
  /** Resolves when storage is set up and interrupted turns have been closed. */
  readonly ready: Promise<void>;
  private readonly vault: VaultFs;
  private readonly watcher: VaultWatcher;
  private readonly backends = new Map<ProviderId, ModelBackend>();
  private readonly pending = new Map<string, PendingDecision>();
  private readonly closers = new Set<() => void>();
  private closing = false;

  constructor(options: { dataDir: string; vault: VaultFs; watcher: VaultWatcher; agent?: AgentRuntimeOptions }) {
    this.vault = options.vault;
    this.watcher = options.watcher;
    this.config = new AgentConfig(options.dataDir, options.agent ?? {});
    this.store = new SessionStore(this.config.agentDir);
    this.index = new VaultIndex(options.vault, options.watcher);
    // Read straight from the stored settings: this runs for every path a tool looks at.
    this.paths = new AgentPaths(options.vault, () => this.config.storedSettings.excludedFolders);
    this.changes = new ChangeStore(this.config.agentDir, options.vault, options.watcher, this.index);
    this.external = new ExternalAccess({
      config: this.config,
      store: this.store,
      changes: this.changes,
      vault: options.vault,
      paths: this.paths,
      index: this.index,
      redactInput,
    });
    this.ready = this.init();
  }

  private async init(): Promise<void> {
    await this.config.init();
    if (this.config.storage !== 'ok') return;
    for (const id of await this.store.init()) {
      try {
        await this.recover(id);
      } catch (error) {
        console.warn('[hakdoc] agent could not recover a session:', (error as NodeJS.ErrnoException).code ?? (error as Error).name);
      }
    }
  }

  /**
   * The backend of a provider, created on first use. Throws `EAGENT_NO_KEY` when the server
   * environment does not configure that provider.
   */
  backend(provider: ProviderId = this.config.provider): ModelBackend {
    if (!this.config.isConfigured(provider)) {
      throw new AgentError(
        'EAGENT_NO_KEY',
        this.config.keyConfigured ? `the ${provider} provider is not configured on the server` : 'no model provider is configured on the server',
      );
    }
    let backend = this.backends.get(provider);
    if (!backend) {
      const { createBackend, baseUrl, openai } = this.config.options;
      const key = this.config.keyOf(provider);
      if (createBackend) backend = createBackend(key, provider);
      else if (provider === 'openai' && openai) backend = new OpenAICompatBackend({ baseUrl: openai.baseUrl, ...(openai.apiKey ? { apiKey: openai.apiKey } : {}) });
      else backend = new AnthropicBackend(key, baseUrl ? { baseURL: baseUrl } : {});
      this.backends.set(provider, backend);
    }
    return backend;
  }

  /** Registers something to shut when the server stops (an open event stream, a quick action). */
  onClose(closer: () => void): () => void {
    this.closers.add(closer);
    return () => this.closers.delete(closer);
  }

  get isClosing(): boolean {
    return this.closing;
  }

  /** Stops running turns, ends open streams and waits for the logs to reach the disk. */
  async close(): Promise<void> {
    this.closing = true;
    const running = this.store.runningSessions();
    for (const session of running) session.running?.abort.abort();
    await Promise.race([
      Promise.all(running.map((session) => session.running?.done.catch(() => undefined))),
      new Promise((resolve) => setTimeout(resolve, 2_000).unref()),
    ]);
    // Streams are ended after the turns, so connected clients still receive each turn's last event.
    for (const closer of [...this.closers]) closer();
    this.closers.clear();
    // An outside agent's write that is in progress finishes; later ones are refused.
    await this.external.close();
    this.store.close();
    this.index.stop();
    await this.store.flush();
  }

  // ------------------------------------------------------------ status

  private requireStorage(): void {
    if (this.config.storage !== 'ok') throw new AgentError('EAGENT_STORAGE', 'the agent data directory is not available');
  }

  private requireUsable(): AgentSettings {
    const settings = this.config.current;
    if (!this.config.keyConfigured) throw new AgentError('EAGENT_NO_KEY', 'no model provider is configured on the server');
    if (!settings.enabled) throw new AgentError('EAGENT_DISABLED', 'the agent is turned off in settings');
    return settings;
  }

  async verify(): Promise<VerifyResult> {
    if (!this.config.keyConfigured) throw new AgentError('EAGENT_NO_KEY', 'no model provider is configured on the server');
    const provider = this.config.provider;
    const model = this.config.modelOf(provider);
    if (!model) return { ok: false, reason: 'model_not_found' };
    return this.backend(provider).verify(model);
  }

  // ---------------------------------------------------------- sessions

  listSessions(): SessionSummary[] {
    return this.store.list(TOOLS_VERSION);
  }

  /** A model a session may use with its provider. */
  private checkModel(model: string | null, provider: ProviderId, settings: AgentSettings): string {
    if (provider === 'openai') {
      // Any model the owner's server offers: there is no list to check against, only the shape of a name.
      if (!model) {
        throw new AgentError('EINVAL', 'no model is named for the OpenAI-compatible provider; set HAKDOC_OPENAI_MODEL on the server or choose one in settings');
      }
      if (!MODEL_NAME.test(model)) throw new AgentError('EINVAL', `"${clip(model, 80)}" is not a model name`);
      return model;
    }
    if (!model || !settings.models.some((option) => option.id === model)) {
      throw new AgentError('EINVAL', `model "${clip(model ?? '', 80)}" is not in the configured model list`);
    }
    return model;
  }

  async createSession(raw: unknown): Promise<SessionDetail> {
    this.requireStorage();
    const parsed = sessionOptionsSchema.safeParse(raw ?? {});
    if (!parsed.success) throw invalid(parsed.error);
    const settings = this.config.current;
    // The provider is fixed for the life of the chat: the two keep history in forms the other
    // cannot fully read back (stored reasoning on one side, tool-call ids on the other).
    const provider = parsed.data.provider ?? this.config.provider;
    if (parsed.data.provider && !this.config.isConfigured(provider)) {
      throw new AgentError('EINVAL', `the ${provider} provider is not configured on the server`);
    }
    const session = await this.store.create({
      provider,
      model: this.checkModel(parsed.data.model ?? this.config.modelOf(provider), provider, settings),
      effort: parsed.data.effort ?? settings.effort,
      writeMode: parsed.data.writeMode ?? settings.writeMode,
      toolsVersion: TOOLS_VERSION,
      // Frozen here for the life of the session; see buildSystemPrompt.
      system: buildSystemPrompt(settings.instructions),
      tools: structuredClone(AGENT_TOOLS) as unknown[],
    });
    return this.store.detail(session.meta, TOOLS_VERSION);
  }

  async getSession(id: string): Promise<{ session: SessionDetail; turns: TurnRecord[]; pendingChanges: Change[] }> {
    const meta = this.store.meta(id);
    const pendingChanges: Change[] = [];
    for (const [changeId, entry] of this.pending) {
      if (entry.sessionId !== id) continue;
      const contents = await this.changes.get(changeId);
      if (contents?.change.status === 'pending') pendingChanges.push(contents.change);
    }
    return { session: this.store.detail(meta, TOOLS_VERSION), turns: meta.turns, pendingChanges };
  }

  async patchSession(id: string, raw: unknown): Promise<SessionDetail> {
    const meta = this.store.meta(id);
    const parsed = sessionOptionsSchema.safeParse(raw ?? {});
    if (!parsed.success) throw invalid(parsed.error);
    if (this.store.isRunning(id)) throw new AgentError('EAGENT_BUSY', 'a turn is running in this session');
    if (parsed.data.provider !== undefined && parsed.data.provider !== (meta.provider ?? 'anthropic')) {
      throw new AgentError('EINVAL', 'a chat keeps the provider it was started with; start a new chat to use another one');
    }
    if (meta.kind === 'external' && (parsed.data.model !== undefined || parsed.data.effort !== undefined || parsed.data.writeMode !== undefined)) {
      throw new AgentError('EINVAL', 'this is a record of an outside agent\'s changes; only its title can be changed');
    }
    const session = await this.store.load(id);
    const changed: { title?: string; model?: string; effort?: SessionDetail['effort']; writeMode?: SessionDetail['writeMode'] } = {};
    const { title, model, effort, writeMode } = parsed.data;
    if (title !== undefined && title !== meta.title) {
      meta.title = title;
      meta.titleSet = true;
      changed.title = title;
    }
    if (model !== undefined && model !== meta.model) {
      meta.model = this.checkModel(model, meta.provider ?? 'anthropic', this.config.current);
      changed.model = model;
    }
    if (effort !== undefined && effort !== meta.effort) {
      meta.effort = effort;
      changed.effort = effort;
    }
    if (writeMode !== undefined && writeMode !== meta.writeMode) {
      meta.writeMode = writeMode;
      changed.writeMode = writeMode;
    }
    if (Object.keys(changed).length > 0) {
      this.store.emit(session, null, { type: 'session.updated', ...changed });
      await this.store.saveMeta(session);
    }
    return this.store.detail(meta, TOOLS_VERSION);
  }

  async deleteSession(id: string): Promise<void> {
    const meta = this.store.meta(id);
    if (this.store.isRunning(id)) throw new AgentError('EAGENT_BUSY', 'a turn is running in this session; stop it first');
    const turnIds = meta.turns.map((turn) => turn.id);
    const changeIds = meta.turns.flatMap((turn) => turn.changeIds);
    await this.store.delete(id);
    await this.changes.discard(turnIds, changeIds);
  }

  // -------------------------------------------------------------- turns

  async startTurn(sessionId: string, raw: unknown): Promise<{ turnId: string; seq: number }> {
    if (this.store.has(sessionId) && this.store.meta(sessionId).kind === 'external') {
      throw new AgentError('EINVAL', 'this is a record of an outside agent\'s changes, not a chat; start a new chat instead');
    }
    const settings = this.requireUsable();
    this.requireStorage();
    const meta = this.store.meta(sessionId);
    if (meta.toolsVersion !== TOOLS_VERSION) {
      throw new AgentError('EAGENT_ARCHIVED', 'this chat was created with an older tool set; continue in a new chat');
    }
    // Sessions from before there was a choice of provider are Claude sessions.
    const backend = this.backend(meta.provider ?? 'anthropic');
    const session = await this.store.load(sessionId);
    const busy = (): void => {
      if (session.running || session.maintenance) throw new AgentError('EAGENT_BUSY', 'a turn is already running in this session');
      if (this.store.runningCount() >= settings.limits.maxConcurrentTurns) {
        throw new AgentError('EAGENT_BUSY', 'too many turns are running; wait for one to finish');
      }
    };
    busy();
    if (meta.lastContextTokens > settings.limits.maxContextTokens) {
      throw new AgentError('EAGENT_CONTEXT_FULL', 'this conversation is full; continue in a new chat');
    }
    const prepared = await this.prepareTurn(session, raw);
    // Checked again without an await in between: two requests must not both get past it.
    busy();

    const turnId = this.store.newTurnId();
    const abort = new AbortController();
    const turn: TurnRecord = { id: turnId, startedAt: Date.now(), firstSeq: session.seq, changeIds: [], outputTokens: 0 };
    const running = { turnId, abort, done: Promise.resolve(), autoApprove: false };
    session.running = running;
    try {
      meta.activeTurn = turnId;
      this.store.registerTurn(session, turn);
      await this.store.saveMeta(session);
      this.repairDanglingToolUse(session);
      session.messages.push({ role: 'user', content: prepared.blocks });
      meta.pendingUndo = [];
      await this.store.persistMessages(session);
    } catch (error) {
      session.running = null;
      meta.activeTurn = null;
      meta.turns = meta.turns.filter((candidate) => candidate.id !== turnId);
      console.warn('[hakdoc] agent could not store a turn:', (error as NodeJS.ErrnoException).code ?? (error as Error).name);
      throw new AgentError('EAGENT_STORAGE', 'the agent data directory could not be written');
    }

    const started = this.store.emit(session, turnId, {
      type: 'turn.started',
      userText: prepared.userText,
      ...(prepared.command ? { command: prepared.command } : {}),
      context: prepared.logged,
      model: meta.model,
      writeMode: meta.writeMode,
    });
    turn.firstSeq = started.seq;
    if (!meta.titleSet && meta.turns.length === 1) {
      meta.title = clip(prepared.userText.replace(/\s+/g, ' ').trim(), 60) || meta.title;
      this.store.emit(session, null, { type: 'session.updated', title: meta.title });
    }
    // The index is built in the background while the model writes its first answer.
    void this.index.ready();
    running.done = this.executeTurn(session, turn, backend, settings, prepared.localTime);
    return { turnId, seq: started.seq };
  }

  cancelTurn(sessionId: string, turnId: string): void {
    const meta = this.store.meta(sessionId);
    if (!meta.turns.some((turn) => turn.id === turnId)) throw new AgentError('ENOENT', 'no such turn');
    // A turn that already finished is left alone: cancelling is idempotent.
    const session = this.store.runningSessions().find((candidate) => candidate.meta.id === sessionId);
    if (session?.running?.turnId === turnId) session.running.abort.abort();
  }

  private async executeTurn(session: LiveSession, turn: TurnRecord, backend: ModelBackend, settings: AgentSettings, localTime: string): Promise<void> {
    const { meta } = session;
    const signal = session.running?.abort.signal ?? AbortSignal.abort();
    let result: { reason: FinishReason; detail?: string };
    try {
      result = await runTurn(session.messages, {
        backend,
        model: meta.model,
        system: meta.system,
        tools: meta.tools,
        effort: meta.effort,
        limits: settings.limits,
        signal,
        emit: (body) => {
          this.store.emit(session, turn.id, body);
        },
        runTool: (call, toolSignal) => this.runTool(session, turn, settings, localTime, call, toolSignal),
        persist: () => this.store.persistMessages(session),
        onUsage: (usage, turnOutputTokens) => {
          turn.outputTokens = turnOutputTokens;
          meta.lastContextTokens = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
        },
      });
    } catch (error) {
      // Only the kind of failure is logged: an error object can carry request content.
      console.error('[hakdoc] agent turn failed:', (error as NodeJS.ErrnoException).code ?? (error as Error).name);
      result = { reason: 'error', detail: 'internal' };
    }
    // A turn stopped by a shutdown was not stopped by the user.
    if (this.closing && result.reason === 'cancelled') result = { reason: 'error', detail: 'server_restarted' };
    try {
      await this.finishTurn(session, turn, result.reason, result.detail);
    } catch (error) {
      console.error('[hakdoc] agent could not close a turn:', (error as NodeJS.ErrnoException).code ?? (error as Error).name);
      session.running = null;
    }
  }

  private async finishTurn(session: LiveSession, turn: TurnRecord, reason: FinishReason, detail: string | undefined): Promise<void> {
    const undoable = await this.changes.hasSnapshot(turn.id).catch(() => false);
    const event = this.store.emit(session, turn.id, {
      type: 'turn.finished',
      reason,
      ...(detail === undefined ? {} : { detail }),
      changeIds: turn.changeIds,
      undoable,
    });
    turn.finishedAt = event.ts;
    turn.reason = reason;
    if (detail !== undefined) turn.detail = detail;
    turn.lastSeq = event.seq;
    turn.undoable = undoable;
    session.meta.activeTurn = null;
    session.running = null;
    await this.store.saveMeta(session);
    await this.applyRetention(session);
  }

  /** Snapshots and change records are kept for the most recent turns or a month, whichever keeps more. */
  private async applyRetention(session: LiveSession): Promise<void> {
    const cutoff = Date.now() - RETENTION_MS;
    const older = session.meta.turns.slice(0, -RETAINED_TURNS).filter((turn) => !turn.pruned && (turn.finishedAt ?? turn.startedAt) < cutoff);
    if (older.length === 0) return;
    for (const turn of older) {
      await this.changes.discard([turn.id], turn.changeIds).catch(() => undefined);
      turn.pruned = true;
      turn.undoable = false;
    }
    await this.store.saveMeta(session);
  }

  /**
   * History must never end with tool calls that have no results (a crash, or a bug, between storing
   * the assistant message and its results): the API would reject the next request.
   */
  private repairDanglingToolUse(session: LiveSession): void {
    const ids = danglingToolUses(session.messages);
    if (ids.length === 0) return;
    session.messages.push({
      role: 'user',
      content: ids.map((id) => ({ type: 'tool_result', tool_use_id: id, content: INTERRUPTED_TOOL_RESULT, is_error: true })),
    });
  }

  /** Close a turn the previous server process left open. */
  private async recover(sessionId: string): Promise<void> {
    const session = await this.store.load(sessionId);
    const { meta } = session;
    const turnId = meta.activeTurn;
    if (!turnId) return;
    const started = session.events.some((event) => event.type === 'turn.started' && event.turnId === turnId);
    const finished = session.events.some((event) => event.type === 'turn.finished' && event.turnId === turnId);
    if (!started) {
      // The process died before the turn became visible to anyone.
      meta.turns = meta.turns.filter((turn) => turn.id !== turnId);
    } else {
      // The log says what happened; what only the record knows about a turn is carried over.
      const known = new Map(meta.turns.map((turn) => [turn.id, turn]));
      meta.turns = turnsFromEvents(session.events).map((turn) => {
        const before = known.get(turn.id);
        return {
          ...turn,
          ...(before?.pruned ? { pruned: true, undoable: false } : {}),
          ...(before?.snapshotBytes === undefined ? {} : { snapshotBytes: before.snapshotBytes }),
        };
      });
      if (!finished) {
        const open = new Set<string>();
        for (const event of session.events) {
          if (event.type === 'session.updated' || event.turnId !== turnId) continue;
          if (event.type === 'change.proposed') open.add(event.change.id);
          else if (event.type === 'change.applied' || event.type === 'change.rejected' || event.type === 'change.failed') open.delete(event.changeId);
        }
        for (const changeId of open) {
          // The change record is written before the event that reports it: when the record already
          // has an outcome, the event was lost with the process and is supplied now.
          const recorded = (await this.changes.get(changeId))?.change;
          if (recorded?.status === 'applied') {
            this.store.emit(session, turnId, {
              type: 'change.applied',
              changeId,
              files: recorded.files.map((file) => ({ op: file.op, path: file.path, ...(file.fromPath === undefined ? {} : { fromPath: file.fromPath }) })),
            });
          } else if (recorded?.status === 'rejected') {
            this.store.emit(session, turnId, { type: 'change.rejected', changeId, by: 'user', ...(recorded.note ? { note: recorded.note } : {}) });
          } else if (recorded?.status === 'stale' || recorded?.status === 'failed') {
            this.store.emit(session, turnId, { type: 'change.failed', changeId, status: recorded.status, error: recorded.error ?? 'server_restarted' });
          } else {
            await this.changes.setStatus(changeId, 'failed', { error: 'server_restarted' });
            this.store.emit(session, turnId, { type: 'change.failed', changeId, status: 'failed', error: 'server_restarted' });
          }
        }
        this.repairDanglingToolUse(session);
        await this.store.persistMessages(session);
        const undoable = await this.changes.hasSnapshot(turnId).catch(() => false);
        this.store.finishInterruptedTurn(session, turnId, 'error', 'server_restarted', undoable);
      }
    }
    meta.activeTurn = null;
    await this.store.saveMeta(session);
  }

  /** Validate a turn request and build the user message it becomes (design/agent.md section 5.2). */
  private async prepareTurn(session: LiveSession, raw: unknown): Promise<PreparedTurn> {
    const parsed = turnRequestSchema.safeParse(raw);
    if (!parsed.success) throw invalid(parsed.error);
    const { meta } = session;
    const context = parsed.data.context ?? {};
    const command = parsed.data.command ?? null;
    const text = parsed.data.text ?? '';
    if (command !== null && !isKnownCommand(command)) throw new AgentError('EINVAL', `unknown command "${clip(command, 40)}"`);
    if (text.trim() === '' && (command === null || commandNeedsText(command))) throw new AgentError('EINVAL', 'text must not be empty');
    const previous = [...meta.turns].reverse().find((turn) => turn.reason !== undefined);
    const userText = command === null ? text : expandCommand(command, text, previous?.reason);

    let localTime = moment().format();
    if (context.localTime) {
      const reported = moment.parseZone(context.localTime, moment.ISO_8601, true);
      if (!reported.isValid()) throw new AgentError('EINVAL', 'context.localTime must be an ISO 8601 time with a UTC offset');
      localTime = reported.format();
    }

    const pathArgument = async (value: string, name: string): Promise<string> => {
      try {
        return await this.paths.resolve(value, 'read', name);
      } catch (error) {
        if (error instanceof ToolFailure) throw new AgentError('EINVAL', error.message);
        throw error;
      }
    };

    // A note the agent may not see is dropped without a word; the client greys such a chip out.
    let activeFile: string | undefined;
    if (context.activeFile) activeFile = await this.paths.resolve(context.activeFile, 'any', 'activeFile').catch(() => undefined);

    const blocks: Array<{ type: 'text'; text: string }> = [];
    for (const undo of meta.pendingUndo) blocks.push({ type: 'text', text: undoNote(undo.kind, undo.paths) });

    let selection: { path: string; fromLine?: number; toLine?: number } | undefined;
    let selectionText: string | undefined;
    if (context.selection) {
      selection = {
        path: await pathArgument(context.selection.path, 'context.selection.path'),
        ...(context.selection.fromLine === undefined ? {} : { fromLine: context.selection.fromLine }),
        ...(context.selection.toLine === undefined ? {} : { toLine: context.selection.toLine }),
      };
      selectionText = context.selection.text;
    }
    const mentions: string[] = [];
    for (const mention of context.mentions ?? []) {
      const resolved = await pathArgument(mention, 'context.mentions');
      if (!mentions.includes(resolved)) mentions.push(resolved);
    }

    blocks.push({
      type: 'text',
      text: buildContextBlock({
        localTime,
        ...(context.timeZone ? { timeZone: context.timeZone } : {}),
        writeMode: meta.writeMode,
        ...(activeFile ? { activeFile } : {}),
        ...(selection ? { selection } : {}),
        mentions,
      }),
    });
    if (selection && selectionText !== undefined && selectionText !== '') {
      const cut = selectionText.length > MAX_SELECTION_CHARS;
      blocks.push({
        type: 'text',
        text: selectionBlock(selection.path, cut ? selectionText.slice(0, MAX_SELECTION_CHARS) : selectionText, cut ? MAX_SELECTION_CHARS : undefined),
      });
    }
    // Small mentioned notes travel with the message; larger ones are named in the context block
    // only, and the model reads them with read_note when it needs them.
    let budget = MAX_MENTIONS_TOTAL_BYTES;
    for (const mention of mentions) {
      const stat = await this.vault.stat(mention).catch(() => null);
      if (!stat || stat.type !== 'file' || stat.size > MAX_MENTION_BYTES || stat.size > budget) continue;
      const bytes = await this.vault.read(mention).catch(() => null);
      if (!bytes) continue;
      let content: string;
      try {
        content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        continue;
      }
      budget -= stat.size;
      session.readHashes.set(mention, sha256(bytes));
      blocks.push({ type: 'text', text: noteBlock(mention, content) });
    }
    blocks.push({ type: 'text', text: userText });

    return {
      userText,
      ...(command === null ? {} : { command }),
      blocks,
      localTime,
      logged: {
        ...(activeFile ? { activeFile } : {}),
        ...(selection ? { selection } : {}),
        ...(mentions.length > 0 ? { mentions } : {}),
        localTime,
        ...(context.timeZone ? { timeZone: context.timeZone } : {}),
      },
    };
  }

  // -------------------------------------------------------------- tools

  /** Run one tool call. Every failure becomes an error result for the model; nothing is thrown. */
  private async runTool(
    session: LiveSession,
    turn: TurnRecord,
    settings: AgentSettings,
    localTime: string,
    call: ToolCall,
    signal: AbortSignal,
  ): Promise<ToolCallResult> {
    if (!isToolName(call.name)) {
      return { content: `There is no tool named "${clip(call.name, 60)}".`, isError: true, summary: 'Unknown tool' };
    }
    // Eager input streaming turns off the API's validation of tool inputs, so it happens here.
    const validated = validateCall(call.name, call.input);
    if (!validated.ok) {
      return {
        content: JSON.stringify({ INVALID_JSON: clip(JSON.stringify(call.input) ?? '', 4_000), reason: validated.reason }),
        isError: true,
        summary: `Invalid input for ${call.name}`,
      };
    }
    this.store.emit(session, turn.id, { type: 'tool.input', callId: call.id, name: call.name, input: redactInput(validated.input) });
    const ctx: ToolContext = {
      vault: this.vault,
      paths: this.paths,
      index: this.index,
      readHashes: session.readHashes,
      localTime,
      signal,
    };
    try {
      const outcome = await validated.run(ctx);
      if (outcome.kind === 'output') return { content: outcome.content, isError: false, summary: outcome.summary };
      return await this.gate(session, turn, settings, call, outcome, signal);
    } catch (error) {
      if (error instanceof ToolFailure) return { content: error.message, isError: true, summary: clip(error.message, 140) };
      if (error instanceof VaultError) {
        const message = `The vault refused this operation (${error.code}).`;
        return { content: message, isError: true, summary: message };
      }
      console.error(`[hakdoc] agent tool ${call.name} failed:`, (error as NodeJS.ErrnoException).code ?? (error as Error).name);
      return { content: 'The tool failed unexpectedly. Nothing was changed.', isError: true, summary: `${call.name} failed` };
    }
  }

  /**
   * The change gate: propose, decide, apply. Enforced here, in the executor, for every write tool:
   * the tool list the model sees is the same in ask and in auto mode.
   */
  private async gate(
    session: LiveSession,
    turn: TurnRecord,
    settings: AgentSettings,
    call: ToolCall,
    plan: ToolChange,
    signal: AbortSignal,
  ): Promise<ToolCallResult> {
    const change = await this.changes.propose({
      sessionId: session.meta.id,
      turnId: turn.id,
      callId: call.id,
      tool: call.name,
      summary: plan.summary,
      files: plan.files,
    });
    turn.changeIds.push(change.id);
    this.store.emit(session, turn.id, { type: 'change.proposed', change });

    // The mode is read at the moment the call runs: "approve all for this turn" takes effect mid-turn.
    const auto = session.meta.writeMode === 'auto' || session.running?.autoApprove === true;
    const decision: Decision = auto ? { approve: true, by: 'user' } : await this.awaitDecision(change, session, settings.limits.approvalTimeoutMs, signal);

    if (!decision.approve) {
      await this.changes.setStatus(change.id, 'rejected', decision.note ? { note: decision.note } : {}).catch(() => undefined);
      this.store.emit(session, turn.id, {
        type: 'change.rejected',
        changeId: change.id,
        by: decision.by,
        ...(decision.note ? { note: decision.note } : {}),
      });
      decision.respond?.({ status: 'rejected' });
      const content =
        decision.by === 'timeout'
          ? 'No response from the user; the change was not applied.'
          : decision.by === 'cancel'
            ? 'The user stopped the turn before deciding; the change was not applied.'
            : `The user declined this change.${decision.note ? ` ${decision.note}` : ''}`;
      return { content, isError: true, summary: `${change.summary} (not applied)`, changeId: change.id };
    }
    if (decision.applyToTurn && session.running) session.running.autoApprove = true;

    let outcome: ApplyOutcome;
    try {
      outcome = await this.changes.apply(change.id, `agent:${turn.id}`);
    } catch (error) {
      const code = error instanceof VaultError ? error.code : ((error as NodeJS.ErrnoException).code ?? 'EIO');
      outcome = { status: 'failed', error: `Could not write ${change.files[0]?.path ?? ''}: ${code}` };
      await this.changes.setStatus(change.id, 'failed', { error: outcome.error }).catch(() => undefined);
    }
    // Whatever happened, the request that decided gets its answer: it is waiting on this.
    decision.respond?.(outcome.status === 'applied' ? { status: 'applied' } : { status: outcome.status, error: outcome.error });

    if (outcome.status !== 'applied') {
      this.store.emit(session, turn.id, { type: 'change.failed', changeId: change.id, status: outcome.status, error: outcome.error });
      return {
        content: outcome.status === 'stale' ? STALE_MESSAGE : outcome.error,
        isError: true,
        summary: `${change.summary} (${outcome.status === 'stale' ? 'file changed' : 'failed'})`,
        changeId: change.id,
      };
    }
    this.store.emit(session, turn.id, {
      type: 'change.applied',
      changeId: change.id,
      files: change.files.map((file) => ({ op: file.op, path: file.path, ...(file.fromPath === undefined ? {} : { fromPath: file.fromPath }) })),
    });
    rememberWrites(session.readHashes, call.name, change);
    return { content: JSON.stringify(plan.result(change.id)), isError: false, summary: change.summary, changeId: change.id };
  }

  private awaitDecision(change: Change, session: LiveSession, timeoutMs: number, signal: AbortSignal): Promise<Decision> {
    return new Promise<Decision>((resolve) => {
      const settle = (decision: Decision): void => {
        if (!this.pending.delete(change.id)) return;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve(decision);
      };
      const onAbort = (): void => settle({ approve: false, by: 'cancel' });
      const timer = setTimeout(() => settle({ approve: false, by: 'timeout', note: 'no response' }), timeoutMs);
      timer.unref();
      this.pending.set(change.id, { sessionId: session.meta.id, settle });
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  // ------------------------------------------------------------ changes

  async getChange(id: string): Promise<ChangeContents> {
    const contents = await this.changes.get(id);
    if (!contents) throw new AgentError('ENOENT', 'no such change');
    return contents;
  }

  /** The user's verdict on a pending change. Resolves once the write has been attempted. */
  async decide(id: string, raw: unknown): Promise<DecisionResult> {
    const parsed = decisionSchema.safeParse(raw);
    if (!parsed.success) throw invalid(parsed.error);
    const entry = this.pending.get(id);
    if (!entry) {
      if (!(await this.changes.get(id))) throw new AgentError('ENOENT', 'no such change');
      throw new AgentError('EAGENT_NOT_PENDING', 'this change has already been decided');
    }
    return new Promise<DecisionResult>((respond) => {
      entry.settle({
        approve: parsed.data.decision === 'approve',
        by: 'user',
        ...(parsed.data.note?.trim() ? { note: parsed.data.note.trim() } : {}),
        applyToTurn: parsed.data.decision === 'approve' && parsed.data.applyToTurn === true,
        respond,
      });
    });
  }

  private async withMaintenance<T>(session: LiveSession, task: () => Promise<T>): Promise<T> {
    if (session.running || session.maintenance) throw new AgentError('EAGENT_BUSY', 'a turn or an undo is running in this session');
    session.maintenance = true;
    try {
      return await task();
    } finally {
      session.maintenance = false;
    }
  }

  async undoTurn(turnId: string, raw: unknown): Promise<UndoResult> {
    const force = (raw as { force?: unknown } | null | undefined)?.force === true;
    const sessionId = this.store.sessionOfTurn(turnId);
    if (!sessionId) throw new AgentError('ENOENT', 'no such turn');
    const session = await this.store.load(sessionId);
    // Undo and an outside agent's writes share one lock: both rewrite files and snapshot manifests.
    return this.external.exclusive(() => this.withMaintenance(session, async () => {
      // Only the latest turn that still has file operations can be undone; an older one would need a merge.
      let latest: TurnRecord | undefined;
      for (const turn of [...session.meta.turns].reverse()) {
        if (!turn.undone && !turn.pruned && (await this.changes.hasSnapshot(turn.id))) {
          latest = turn;
          break;
        }
      }
      if (!latest || latest.id !== turnId) {
        throw new AgentError('EINVAL', 'only the latest turn that changed files, and is not undone yet, can be undone');
      }
      const result = await this.changes.undoTurn(turnId, force, `agent:${turnId}`);
      if (result.complete) {
        latest.undone = true;
        latest.undoable = false;
        for (const changeId of latest.changeIds) {
          const contents = await this.changes.get(changeId);
          if (contents?.change.status === 'applied') await this.changes.setStatus(changeId, 'undone');
        }
      }
      // The note for the model's next message; an external session has no next message.
      if (result.restored.length > 0 && session.meta.kind !== 'external') session.meta.pendingUndo.push({ kind: 'turn', paths: result.restored });
      this.store.emit(session, turnId, { type: 'turn.undone', restored: result.restored, conflicts: result.conflicts });
      await this.store.saveMeta(session);
      return { restored: result.restored, conflicts: result.conflicts };
    }));
  }

  /** Revert one applied change (an addition to design/agent.md section 9, which has per-turn undo only). */
  async undoChange(id: string, raw: unknown): Promise<UndoResult> {
    const force = (raw as { force?: unknown } | null | undefined)?.force === true;
    const contents = await this.changes.get(id);
    if (!contents) throw new AgentError('ENOENT', 'no such change');
    if (contents.change.status !== 'applied') throw new AgentError('EINVAL', 'only an applied change can be undone');
    const session = await this.store.load(contents.change.sessionId);
    return this.external.exclusive(() => this.withMaintenance(session, async () => {
      const result = await this.changes.undoChange(id, force, `agent:${contents.change.turnId}`);
      if (result.restored.length > 0 && session.meta.kind !== 'external') session.meta.pendingUndo.push({ kind: 'changes', paths: result.restored });
      const turn = session.turn(contents.change.turnId);
      if (turn) turn.undoable = await this.changes.hasSnapshot(turn.id).catch(() => false);
      this.store.emit(session, contents.change.turnId, {
        type: 'change.undone',
        changeId: id,
        restored: result.restored,
        conflicts: result.conflicts,
      });
      await this.store.saveMeta(session);
      return { restored: result.restored, conflicts: result.conflicts };
    }));
  }
}
