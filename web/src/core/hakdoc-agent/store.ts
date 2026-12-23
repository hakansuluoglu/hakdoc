// What every agent view of this tab shares: the server's status, the session list, and one live
// follower per open session. No DOM here; views subscribe and render.
import type {
  AgentEvent,
  AgentSettings,
  AgentSettingsPatch,
  AgentStatus,
  Change,
  ChangeContents,
  DecisionRequest,
  DecisionResult,
  McpInfo,
  QuickEvent,
  QuickRequest,
  SessionDetail,
  SessionSummary,
  TurnRequest,
  UndoResult,
  VerifyResult,
  WriteMode,
} from '@shared/agent/protocol.ts';
import type { EventStreamOptions, SessionOptions, SessionState, StreamState } from '../../server/agent-api';
import { applyEvent, createTranscript, runningTurn, type TranscriptState } from './reducer';

/** The part of an event stream the store uses (`AgentEventStream` has it). */
export interface StreamHandle {
  lastSeq: number;
  readonly state: StreamState;
  close(): void;
  nudge(): void;
}

/** The transport the pane is built on: `AgentApi` in the app, a scripted fake in unit tests. */
export interface AgentApiLike {
  status(): Promise<AgentStatus>;
  verify(): Promise<VerifyResult>;
  settings(): Promise<AgentSettings>;
  updateSettings(patch: AgentSettingsPatch): Promise<AgentSettings>;
  mcp(): Promise<McpInfo>;
  rotateMcpToken(): Promise<McpInfo>;
  sessions(): Promise<SessionSummary[]>;
  createSession(options?: SessionOptions): Promise<SessionDetail>;
  session(id: string): Promise<SessionState>;
  updateSession(id: string, patch: SessionOptions & { title?: string }): Promise<SessionDetail>;
  deleteSession(id: string): Promise<void>;
  sendTurn(sessionId: string, request: TurnRequest): Promise<{ turnId: string; seq: number }>;
  cancelTurn(sessionId: string, turnId: string): Promise<void>;
  undoTurn(turnId: string, force?: boolean): Promise<UndoResult>;
  change(id: string): Promise<ChangeContents>;
  decide(id: string, decision: DecisionRequest): Promise<DecisionResult>;
  undoChange(id: string, force?: boolean): Promise<UndoResult>;
  events(sessionId: string, options: EventStreamOptions): StreamHandle;
  quick(
    request: QuickRequest,
    options: { onText(text: string): void; signal?: AbortSignal },
  ): Promise<Extract<QuickEvent, { type: 'done' | 'error' }>>;
}

export interface Failure {
  /** The API's error code (`EOFFLINE`, `EAGENT_BUSY`, …) or `null` for anything else. */
  code: string | null;
  message: string;
}

export function toFailure(error: unknown): Failure {
  const candidate = error as { code?: unknown; message?: unknown } | null;
  return {
    code: candidate && typeof candidate.code === 'string' ? candidate.code : null,
    message: candidate && typeof candidate.message === 'string' ? candidate.message : String(error),
  };
}

export type LoadState = 'idle' | 'loading' | 'ready' | 'error';

/** One session followed live. Shared by every view that shows it; closed when the last one lets go. */
export class SessionFollower {
  readonly id: string;
  transcript: TranscriptState = createTranscript();
  detail: SessionDetail | null = null;
  streamState: StreamState = 'connecting';
  /** The session is gone or the server refuses it: nothing more will arrive. */
  failure: Failure | null = null;
  /** The whole stored history has been replayed (or could not be asked for). */
  caughtUp = false;
  private readonly store: AgentStore;
  private stream: StreamHandle | null = null;
  private refs = 0;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  /** `lastSeq` of the session when `detail` was read; older `session.updated` events are history. */
  private detailSeq = 0;
  private wasWaiting = false;

  constructor(store: AgentStore, id: string, detail?: SessionDetail) {
    this.store = store;
    this.id = id;
    if (detail) {
      this.detail = detail;
      this.detailSeq = detail.lastSeq;
      if (detail.lastSeq === 0) this.caughtUp = true;
    }
  }

  retain(): this {
    this.refs++;
    if (this.closeTimer !== null) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    if (!this.stream && !this.failure) this.open();
    return this;
  }

  release(): void {
    this.refs = Math.max(0, this.refs - 1);
    if (this.refs > 0 || this.closeTimer !== null) return;
    // A view that re-renders lets go and takes hold again at once: do not reconnect for that.
    this.closeTimer = setTimeout(() => {
      this.closeTimer = null;
      if (this.refs === 0) this.store.dropFollower(this);
    }, 1000);
  }

  close(): void {
    if (this.closeTimer !== null) clearTimeout(this.closeTimer);
    this.closeTimer = null;
    this.stream?.close();
    this.stream = null;
    this.streamState = 'closed';
  }

  nudge(): void {
    this.stream?.nudge();
  }

  get running(): boolean {
    return runningTurn(this.transcript) !== null;
  }

  get writeMode(): WriteMode {
    return this.detail?.writeMode ?? 'ask';
  }

  get external(): boolean {
    return this.detail?.kind === 'external';
  }

  /** Re-reads the session record: its settings, and the changes waiting for a decision right now. */
  async refreshDetail(): Promise<void> {
    try {
      const state = await this.store.api.session(this.id);
      this.detail = state.session;
      this.detailSeq = state.session.lastSeq;
      for (const change of state.pendingChanges) {
        if (!this.transcript.changes.has(change.id)) this.transcript.changes.set(change.id, change);
      }
      if (this.transcript.lastSeq >= state.session.lastSeq) this.caughtUp = true;
    } catch (error) {
      const failure = toFailure(error);
      if (failure.code === 'ENOENT') {
        this.failure = failure;
        this.close();
      } else {
        // Offline or a hiccup: the stream keeps trying, and what is on screen stays readable.
        this.caughtUp = true;
      }
    }
    this.store.notify();
  }

  private open(): void {
    this.streamState = 'connecting';
    this.stream = this.store.api.events(this.id, {
      after: this.transcript.lastSeq,
      onEvent: (event) => this.onEvent(event),
      onState: (state) => this.onState(state),
      onError: (error) => {
        this.failure = toFailure(error);
        this.stream = null;
        this.streamState = 'closed';
        this.store.notify();
      },
    });
    void this.refreshDetail();
  }

  private onState(state: StreamState): void {
    this.streamState = state;
    if (state === 'waiting') this.wasWaiting = true;
    if (state === 'open' && this.wasWaiting) {
      // Back after an interruption: a change may have been decided elsewhere in the meantime.
      this.wasWaiting = false;
      void this.refreshDetail();
      void this.store.refreshStatus();
    }
    this.store.notify();
  }

  private onEvent(event: AgentEvent): void {
    applyEvent(this.transcript, event);
    if (this.detail) {
      if (event.seq >= this.detailSeq) this.caughtUp = true;
      if (event.type === 'session.updated' && event.seq > this.detailSeq) {
        this.detail = {
          ...this.detail,
          ...(event.title !== undefined ? { title: event.title } : {}),
          ...(event.model !== undefined ? { model: event.model } : {}),
          ...(event.effort !== undefined ? { effort: event.effort } : {}),
          ...(event.writeMode !== undefined ? { writeMode: event.writeMode } : {}),
        };
      }
      if (event.type === 'turn.started') this.detail = { ...this.detail, running: true };
      if (event.type === 'turn.finished') this.detail = { ...this.detail, running: false };
    }
    if (event.type === 'turn.started' || event.type === 'turn.finished' || event.type === 'session.updated') this.store.scheduleSessionsRefresh();
    this.store.notify();
  }
}

export class AgentStore {
  readonly api: AgentApiLike;
  status: AgentStatus | null = null;
  statusState: LoadState = 'idle';
  statusFailure: Failure | null = null;
  sessions: SessionSummary[] = [];
  sessionsState: LoadState = 'idle';
  /** What the browser says about the network; a stream that cannot connect shows in its follower. */
  online = true;
  private readonly listeners = new Set<() => void>();
  private readonly followers = new Map<string, SessionFollower>();
  private statusRequest: Promise<void> | null = null;
  private sessionsRequest: Promise<void> | null = null;
  private sessionsTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(api: AgentApiLike) {
    this.api = api;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(): void {
    if (this.disposed) return;
    for (const listener of Array.from(this.listeners)) {
      try {
        listener();
      } catch (error) {
        console.error(error);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.sessionsTimer !== null) clearTimeout(this.sessionsTimer);
    for (const follower of this.followers.values()) follower.close();
    this.followers.clear();
    this.listeners.clear();
  }

  /** True when the server has a model provider and the agent is usable. */
  get configured(): boolean {
    return !!this.status && this.status.enabled && this.status.keyConfigured && this.status.storage === 'ok';
  }

  get chats(): SessionSummary[] {
    return this.sessions.filter((session) => session.kind !== 'external');
  }

  /** Records of what outside agents changed over MCP, newest first. */
  get externalSessions(): SessionSummary[] {
    return this.sessions.filter((session) => session.kind === 'external');
  }

  refreshStatus(): Promise<void> {
    if (this.statusRequest) return this.statusRequest;
    if (!this.status) this.statusState = 'loading';
    this.statusRequest = this.api
      .status()
      .then((status) => {
        this.status = status;
        this.statusState = 'ready';
        this.statusFailure = null;
      })
      .catch((error: unknown) => {
        this.statusFailure = toFailure(error);
        // What was known before stays on screen; only a first load has nothing to show.
        if (!this.status) this.statusState = 'error';
      })
      .finally(() => {
        this.statusRequest = null;
        this.notify();
      });
    this.notify();
    return this.statusRequest;
  }

  refreshSessions(): Promise<void> {
    if (this.sessionsRequest) return this.sessionsRequest;
    if (this.sessionsState === 'idle') this.sessionsState = 'loading';
    this.sessionsRequest = this.api
      .sessions()
      .then((sessions) => {
        this.sessions = sessions;
        this.sessionsState = 'ready';
      })
      .catch(() => {
        if (this.sessionsState === 'loading') this.sessionsState = 'error';
      })
      .finally(() => {
        this.sessionsRequest = null;
        this.notify();
      });
    return this.sessionsRequest;
  }

  /** Several events in a row (a turn that starts and finishes quickly) cause one re-read. */
  scheduleSessionsRefresh(): void {
    if (this.disposed || this.sessionsTimer !== null) return;
    this.sessionsTimer = setTimeout(() => {
      this.sessionsTimer = null;
      void this.refreshSessions();
    }, 400);
  }

  /** The live follower of a session; the caller must `retain()` it and `release()` it when done. */
  follower(id: string, detail?: SessionDetail): SessionFollower {
    let follower = this.followers.get(id);
    if (!follower) {
      follower = new SessionFollower(this, id, detail);
      this.followers.set(id, follower);
    }
    return follower;
  }

  dropFollower(follower: SessionFollower): void {
    follower.close();
    if (this.followers.get(follower.id) === follower) this.followers.delete(follower.id);
  }

  /** The page became visible again or the device came back online: check every connection now. */
  nudge(): void {
    this.online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    for (const follower of this.followers.values()) follower.nudge();
    void this.refreshStatus();
    void this.refreshSessions();
    this.notify();
  }

  setOnline(online: boolean): void {
    if (this.online === online) return;
    this.online = online;
    this.notify();
  }

  // ------------------------------------------------------------ actions

  async createSession(options: SessionOptions = {}): Promise<SessionFollower> {
    const detail = await this.api.createSession(options);
    this.sessions = [detail, ...this.sessions.filter((session) => session.id !== detail.id)];
    this.notify();
    return this.follower(detail.id, detail);
  }

  async renameSession(id: string, title: string): Promise<void> {
    const detail = await this.api.updateSession(id, { title });
    this.patchSession(detail);
  }

  async setWriteMode(id: string, writeMode: WriteMode): Promise<void> {
    const detail = await this.api.updateSession(id, { writeMode });
    this.patchSession(detail);
  }

  async deleteSession(id: string): Promise<void> {
    await this.api.deleteSession(id);
    const follower = this.followers.get(id);
    if (follower) this.dropFollower(follower);
    this.sessions = this.sessions.filter((session) => session.id !== id);
    this.notify();
  }

  private patchSession(detail: SessionDetail): void {
    const follower = this.followers.get(detail.id);
    if (follower) follower.detail = detail;
    this.sessions = this.sessions.map((session) => (session.id === detail.id ? { ...session, ...detail } : session));
    this.notify();
  }

  /** A change of a session this tab follows, wherever it is. */
  findChange(id: string): Change | null {
    for (const follower of this.followers.values()) {
      const change = follower.transcript.changes.get(id);
      if (change) return change;
    }
    return null;
  }
}
