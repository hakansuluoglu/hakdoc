/**
 * Wire types of the built-in agent's HTTP API (`/api/agent`, design/agent.md section 9), shared by the
 * server that produces them and the browser client that consumes them. Types only: nothing here runs.
 */

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type WriteMode = 'ask' | 'auto';

export type ProviderId = 'anthropic' | 'openai';

export type FinishReason =
  | 'end_turn'
  | 'cancelled'
  | 'budget_exhausted'
  | 'iteration_limit'
  | 'max_tokens'
  | 'refusal'
  | 'context_full'
  | 'error';

/** Error codes the agent routes add to the house set of design/server-api.md. */
export type AgentErrorCode =
  | 'EAGENT_NO_KEY'
  | 'EAGENT_DISABLED'
  | 'EAGENT_STORAGE'
  | 'EAGENT_BUSY'
  | 'EAGENT_ARCHIVED'
  | 'EAGENT_CONTEXT_FULL'
  | 'EAGENT_NOT_PENDING';

export interface AgentModelOption {
  id: string;
  label: string;
}

export interface AgentLimits {
  maxOutputTokensPerTurn: number;
  maxIterations: number;
  maxTokensPerRequest: number;
  /** Advisory model-side budget; `null` turns it off. Minimum 20 000. */
  taskBudgetTokens: number | null;
  maxContextTokens: number;
  approvalTimeoutMs: number;
  maxConcurrentTurns: number;
}

/** `<dataDir>/agent/settings.json`. There is no key field: the key lives only in the server environment. */
export interface AgentSettings {
  version: 1;
  enabled: boolean;
  /**
   * Which configured provider new chats use. `null` (the default) follows the server:
   * `HAKDOC_AGENT_PROVIDER`, or whichever provider is configured. Only providers that the server
   * environment configures can be chosen; where a provider is reached is never a setting.
   */
  provider: ProviderId | null;
  /** The Claude model for new chats (one of `models`). */
  model: string;
  /** The model for the OpenAI-compatible provider; `null` means the server's default (`HAKDOC_OPENAI_MODEL`). */
  openaiModel: string | null;
  quickModel: string | null;
  effort: Effort;
  writeMode: WriteMode;
  showThinking: boolean;
  instructions: string;
  excludedFolders: string[];
  models: AgentModelOption[];
  limits: AgentLimits;
  /** Fields this version does not know are kept as they are. */
  [key: string]: unknown;
}

export type AgentSettingsPatch = Partial<Omit<AgentSettings, 'limits' | 'version'>> & {
  limits?: Partial<AgentLimits>;
};

export interface ProviderStatus {
  id: ProviderId;
  /** For display: "Claude API", "OpenAI-compatible". */
  label: string;
  /** Whether the server environment configures it. Never includes a key. */
  configured: boolean;
  /** The model a new chat would use with it, or `null` when none is named yet. */
  model: string | null;
  /** OpenAI-compatible only: where the server reaches it (set by the owner in the server environment). */
  baseUrl?: string;
}

/** One way to get an agent working, shown while nothing is configured. */
export interface SetupOption {
  id: 'anthropic' | 'openai' | 'mcp';
  title: string;
  /** Lines to add to the environment file, when the option needs any. */
  lines: string[];
  note: string;
}

export interface AgentStatus {
  enabled: boolean;
  /** True when at least one model provider is configured (the name predates the second provider). */
  keyConfigured: boolean;
  storage: 'ok' | 'unavailable';
  /** The provider new chats use. */
  provider: ProviderId;
  /** The model new chats use with that provider; empty when the provider has no model named yet. */
  model: string;
  /** Every provider the server knows, configured or not. */
  providers?: ProviderStatus[];
  effort: Effort;
  writeMode: WriteMode;
  models: AgentModelOption[];
  limits: { maxOutputTokensPerTurn: number; maxIterations: number };
  /**
   * Present only while no provider is configured: what to do on the server. `envVar`, `file` and
   * `apply` describe the Claude API route as before; `options` lists every route, including a
   * local model and connecting an agent of the owner's own over MCP, which needs no key.
   */
  setup?: { envVar: string; file: string; apply: string; options?: SetupOption[] };
}

export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: 'invalid_api_key' | 'permission_denied' | 'model_not_found' | 'network' };

export interface SessionSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  model: string;
  running: boolean;
  /** Created with an older tool set: readable, cannot continue. */
  archived: boolean;
  /**
   * `external`: not a chat but the record of what an outside agent changed through the MCP
   * endpoint. It has turns, changes, diffs and undo like any session, and cannot be continued.
   * Absent means an ordinary chat with the built-in agent.
   */
  kind?: 'agent' | 'external';
  /** For an external session: the name the outside agent gave for itself. */
  client?: string;
  /** Which model provider the session talks to. Absent on sessions from before there was a choice (Claude). */
  provider?: ProviderId;
}

export interface SessionDetail extends SessionSummary {
  effort: Effort;
  writeMode: WriteMode;
  lastSeq: number;
}

export interface TurnRecord {
  id: string;
  startedAt: number;
  finishedAt?: number;
  reason?: FinishReason;
  detail?: string;
  firstSeq: number;
  lastSeq?: number;
  changeIds: string[];
  outputTokens: number;
  /** True while the turn has file operations that an undo can still revert. */
  undoable?: boolean;
  undone?: boolean;
  /** Its snapshots and change records were removed by retention. */
  pruned?: boolean;
  /** Bytes its change records and snapshots take on disk (kept for external sessions, which are capped by size). */
  snapshotBytes?: number;
}

export type ChangeStatus = 'pending' | 'applied' | 'rejected' | 'stale' | 'failed' | 'undone';

export interface ChangeFile {
  op: 'create' | 'modify' | 'move';
  /** Destination path for a move. */
  path: string;
  /** Source path for a move. */
  fromPath?: string;
  /** sha256 hex of the bytes before; `null` when the file must not exist (and for a moved folder). */
  baseHash: string | null;
  /** 0 when the file must not exist. */
  baseMtime: number;
  /** `null` for a pure move. */
  newHash: string | null;
  added: number;
  removed: number;
  /** Unified diff with 3 context lines; `''` for a pure move. */
  diff: string;
  diffTruncated: boolean;
}

export interface Change {
  id: string;
  sessionId: string;
  turnId: string;
  callId: string;
  tool: string;
  status: ChangeStatus;
  summary: string;
  files: ChangeFile[];
  createdAt: number;
  decidedAt?: number;
  /** The user's note on a rejection. */
  note?: string;
  error?: string;
}

export interface ChangeContents {
  change: Change;
  files: Array<{ path: string; before: string | null; after: string | null }>;
}

/** `GET /api/agent/mcp`: what the owner needs to connect an agent of their own over MCP. */
export interface McpInfo {
  /** False when the endpoint is switched off on the server (`HAKDOC_MCP=off`). */
  enabled: boolean;
  /**
   * The endpoint's address as far as the server can tell from the request. Behind a reverse proxy
   * the port may be missing: a page should prefer its own `location.origin + path`.
   */
  url: string;
  /** The endpoint's path on this server (`/mcp`). */
  path: string;
  /** The bearer token a client must send. Empty when the endpoint is off. */
  token: string;
  /** False: the endpoint is read-only (`HAKDOC_MCP_WRITES=off`). */
  writes: boolean;
  /** `env`: fixed by `HAKDOC_MCP_TOKEN` and cannot be rotated from here. `file`: minted and kept by the server. */
  tokenSource: 'env' | 'file';
}

export interface TurnContext {
  activeFile?: string;
  selection?: { path: string; fromLine?: number; toLine?: number; text: string };
  mentions?: string[];
  /** ISO 8601 with the client's UTC offset, e.g. `2026-12-23T10:15:00+03:00`. */
  localTime?: string;
  timeZone?: string;
}

export interface TurnRequest {
  text: string;
  /** `null`, `"resume"`, or a preset id (`summarize`, `continue`, `daily`, `links`). */
  command?: string | null;
  context?: TurnContext;
}

export interface UndoConflict {
  path: string;
  reason: 'modified_since' | 'missing' | 'exists';
}

export interface UndoResult {
  restored: string[];
  conflicts: UndoConflict[];
}

export interface DecisionRequest {
  decision: 'approve' | 'reject';
  /** With `approve`: every later write of the same turn applies without asking. */
  applyToTurn?: boolean;
  note?: string;
}

export interface DecisionResult {
  status: 'applied' | 'rejected' | 'stale' | 'failed';
  error?: string;
}

export interface QuickRequest {
  action: 'continue' | 'summarize' | 'rewrite';
  path: string;
  before?: string | null;
  after?: string | null;
  selection?: string | null;
  instruction?: string | null;
}

export type QuickEvent =
  | { type: 'text'; text: string }
  | { type: 'done'; reason: string }
  | { type: 'error'; code: string; message: string };

interface EventBase {
  seq: number;
  ts: number;
}

interface TurnEventBase extends EventBase {
  turnId: string;
}

/** `context` as received, with the selection text left out (the log is not a second copy of the notes). */
export type LoggedTurnContext = Omit<TurnContext, 'selection'> & {
  selection?: { path: string; fromLine?: number; toLine?: number };
};

export type AgentEvent =
  | (TurnEventBase & {
      type: 'turn.started';
      userText: string;
      command?: string;
      context: LoggedTurnContext;
      model: string;
      writeMode: WriteMode;
      /** Present when the "turn" is one write an outside agent made through the MCP endpoint. */
      external?: { client: string };
    })
  | (TurnEventBase & { type: 'block.start'; blockId: string; kind: 'text' | 'thinking' })
  | (TurnEventBase & { type: 'block.delta'; blockId: string; text: string; full?: true })
  | (TurnEventBase & { type: 'block.stop'; blockId: string })
  | (TurnEventBase & { type: 'tool.started'; callId: string; name: string; iteration: number })
  | (TurnEventBase & { type: 'tool.input'; callId: string; name: string; input: unknown })
  | (TurnEventBase & { type: 'change.proposed'; change: Change })
  | (TurnEventBase & {
      type: 'change.applied';
      changeId: string;
      files: Array<{ op: ChangeFile['op']; path: string; fromPath?: string }>;
    })
  | (TurnEventBase & { type: 'change.rejected'; changeId: string; by: 'user' | 'timeout' | 'cancel'; note?: string })
  | (TurnEventBase & { type: 'change.failed'; changeId: string; status: 'stale' | 'failed'; error: string })
  | (TurnEventBase & { type: 'change.undone'; changeId: string; restored: string[]; conflicts: UndoConflict[] })
  | (TurnEventBase & { type: 'tool.finished'; callId: string; ok: boolean; summary: string; changeId?: string })
  | (TurnEventBase & {
      type: 'usage';
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      turnOutputTokens: number;
      turnOutputLimit: number;
    })
  | (TurnEventBase & { type: 'turn.retrying'; iteration: number })
  | (TurnEventBase & {
      type: 'turn.finished';
      reason: FinishReason;
      detail?: string;
      changeIds: string[];
      undoable: boolean;
    })
  | (TurnEventBase & { type: 'turn.undone'; restored: string[]; conflicts: UndoConflict[] })
  | (EventBase & {
      type: 'session.updated';
      title?: string;
      model?: string;
      effort?: Effort;
      writeMode?: WriteMode;
    });

export type AgentEventType = AgentEvent['type'];

/** An event before the session store has stamped it with `seq`, `ts` and `turnId`. */
export type AgentEventBody = AgentEvent extends infer E
  ? E extends AgentEvent
    ? Omit<E, 'seq' | 'ts' | 'turnId'>
    : never
  : never;
