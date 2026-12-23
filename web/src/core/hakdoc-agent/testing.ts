// Test doubles for the pane: a scripted `AgentApi` that plays events on command, and a host that
// records what the pane asked of the app. No test built on these can reach a server or a model.
import type {
  AgentEvent,
  AgentEventBody,
  AgentSettings,
  AgentSettingsPatch,
  AgentStatus,
  Change,
  ChangeContents,
  ChangeFile,
  DecisionRequest,
  DecisionResult,
  McpInfo,
  QuickEvent,
  QuickRequest,
  SessionDetail,
  SessionSummary,
  TurnRecord,
  TurnRequest,
  UndoResult,
  VerifyResult,
} from '@shared/agent/protocol.ts';
import type { Component } from 'obsidian';
import type { EventStreamOptions, SessionOptions, SessionState, StreamState } from '../../server/agent-api';
import type { AgentHost, MenuEntry, NoteRef, SelectionRef } from './host';
import type { AgentApiLike, StreamHandle } from './store';

export class FakeApiError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string = code, status: number = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const SETUP_OPTIONS: NonNullable<NonNullable<AgentStatus['setup']>['options']> = [
  { id: 'anthropic', title: 'Claude API', lines: ['ANTHROPIC_API_KEY=<your key>'], note: 'Uses the Claude API with a key of your own.' },
  { id: 'openai', title: 'A local model, or another OpenAI-compatible provider', lines: ['OPENAI_BASE_URL=http://<host>:11434/v1', 'HAKDOC_OPENAI_MODEL=<model name>'], note: 'For a model you run yourself.' },
  { id: 'mcp', title: 'Use an agent you already have', lines: [], note: 'Claude Code and other MCP clients can work on your notes.' },
];

export function unconfiguredStatus(): AgentStatus {
  return {
    enabled: true,
    keyConfigured: false,
    storage: 'ok',
    provider: 'anthropic',
    model: 'claude-opus-5-6',
    providers: [
      { id: 'anthropic', label: 'Claude API', configured: false, model: 'claude-opus-5-6' },
      { id: 'openai', label: 'OpenAI-compatible', configured: false, model: null },
    ],
    effort: 'medium',
    writeMode: 'ask',
    models: [{ id: 'claude-opus-5-6', label: 'Claude Opus 5.6' }],
    limits: { maxOutputTokensPerTurn: 48000, maxIterations: 30 },
    setup: { envVar: 'ANTHROPIC_API_KEY', file: '~/hakdoc/.env', apply: 'docker compose up -d', options: SETUP_OPTIONS },
  };
}

export function configuredStatus(patch: Partial<AgentStatus> = {}): AgentStatus {
  const { setup: _setup, ...base } = unconfiguredStatus();
  return {
    ...base,
    keyConfigured: true,
    providers: [
      { id: 'anthropic', label: 'Claude API', configured: true, model: 'claude-opus-5-6' },
      { id: 'openai', label: 'OpenAI-compatible', configured: false, model: null },
    ],
    ...patch,
  };
}

export function defaultSettings(): AgentSettings {
  return {
    version: 1,
    enabled: true,
    provider: null,
    model: 'claude-opus-5-6',
    openaiModel: null,
    quickModel: null,
    effort: 'medium',
    writeMode: 'ask',
    showThinking: true,
    instructions: '',
    excludedFolders: [],
    models: [
      { id: 'claude-opus-5-6', label: 'Claude Opus 5.6' },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    ],
    limits: { maxOutputTokensPerTurn: 48000, maxIterations: 30, maxTokensPerRequest: 32000, taskBudgetTokens: null, maxContextTokens: 400000, approvalTimeoutMs: 1800000, maxConcurrentTurns: 2 },
  };
}

export function makeChange(patch: Partial<Change> & { id: string; turnId: string }, file: Partial<ChangeFile> = {}): Change {
  return {
    sessionId: 's_1',
    callId: `call_${patch.id}`,
    tool: 'edit_note',
    status: 'pending',
    summary: 'Edit Plan.md (+1 −1)',
    files: [
      {
        op: 'modify',
        path: 'Plan.md',
        baseHash: 'a',
        baseMtime: 1,
        newHash: 'b',
        added: 1,
        removed: 1,
        diff: '--- Plan.md\n+++ Plan.md\n@@ -1,3 +1,3 @@\n # Plan\n \n-- [ ] first item\n+- [x] first item\n',
        diffTruncated: false,
        ...file,
      },
    ],
    createdAt: 1,
    ...patch,
  };
}

interface OpenStream {
  sessionId: string;
  options: EventStreamOptions;
  handle: StreamHandle & { closed: boolean; nudges: number };
}

/** The agent API from a script. Every call is recorded in `calls`. */
export class FakeAgentApi implements AgentApiLike {
  statusValue: AgentStatus = unconfiguredStatus();
  settingsValue: AgentSettings = defaultSettings();
  mcpValue: McpInfo = { enabled: true, url: 'http://server.internal/mcp', path: '/mcp', token: 'tok-SECRET-0123456789', writes: true, tokenSource: 'file' };
  verifyValue: VerifyResult = { ok: true };
  sessionList: SessionDetail[] = [];
  turnsOf = new Map<string, TurnRecord[]>();
  changes = new Map<string, Change>();
  logs = new Map<string, AgentEvent[]>();
  streams: OpenStream[] = [];
  calls: Array<{ method: string; args: unknown[] }> = [];
  /** Make the next call of a method fail (once). */
  failures = new Map<string, Error>();
  decideResult: DecisionResult | null = null;
  undoResult: UndoResult | null = null;
  quickText: string[] = ['Hello', ' world'];
  quickFinal: Extract<QuickEvent, { type: 'done' | 'error' }> = { type: 'done', reason: 'end_turn' };
  /** When set, `quick` waits for it before finishing. */
  quickHold: Promise<void> | null = null;
  private counter = 0;
  private clock = 1_766_474_100_000;

  called(method: string): unknown[][] {
    return this.calls.filter((call) => call.method === method).map((call) => call.args);
  }

  private async record<T>(method: string, args: unknown[], result: () => T): Promise<T> {
    this.calls.push({ method, args });
    await Promise.resolve();
    const failure = this.failures.get(method);
    if (failure) {
      this.failures.delete(method);
      throw failure;
    }
    return result();
  }

  // ---------------------------------------------------------------- scripting

  addSession(patch: Partial<SessionDetail> = {}): SessionDetail {
    const id = patch.id ?? `s_${++this.counter}`;
    const detail: SessionDetail = {
      id,
      title: 'Chat',
      createdAt: this.clock,
      updatedAt: this.clock,
      model: 'claude-opus-5-6',
      running: false,
      archived: false,
      effort: 'medium',
      writeMode: 'ask',
      lastSeq: 0,
      ...patch,
    };
    this.sessionList.unshift(detail);
    this.logs.set(id, []);
    return detail;
  }

  /** Append an event to a session's log and deliver it to every open stream of that session. */
  emit(sessionId: string, body: AgentEventBody & { turnId?: string }): AgentEvent {
    const log = this.logs.get(sessionId) ?? [];
    this.logs.set(sessionId, log);
    const seq = (log[log.length - 1]?.seq ?? 0) + 1;
    const event = { ...body, seq, ts: ++this.clock } as AgentEvent;
    log.push(event);
    const detail = this.sessionList.find((session) => session.id === sessionId);
    if (detail) detail.lastSeq = seq;
    if (event.type === 'change.proposed') this.changes.set(event.change.id, event.change);
    for (const stream of this.streams) {
      if (stream.sessionId === sessionId && !stream.handle.closed) {
        stream.handle.lastSeq = seq;
        stream.options.onEvent(event);
      }
    }
    return event;
  }

  /** Start a turn the way the server does and return its id. */
  startTurn(sessionId: string, userText: string, extra: Partial<Extract<AgentEventBody, { type: 'turn.started' }>> = {}): string {
    const turnId = `t_${++this.counter}`;
    this.emit(sessionId, { type: 'turn.started', turnId, userText, context: {}, model: 'claude-opus-5-6', writeMode: 'ask', ...extra });
    return turnId;
  }

  /** A whole streamed text block. */
  text(sessionId: string, turnId: string, blockId: string, pieces: string[]): void {
    this.emit(sessionId, { type: 'block.start', turnId, blockId, kind: 'text' });
    for (const piece of pieces) this.emit(sessionId, { type: 'block.delta', turnId, blockId, text: piece });
    this.emit(sessionId, { type: 'block.stop', turnId, blockId });
  }

  finishTurn(sessionId: string, turnId: string, extra: Partial<Extract<AgentEventBody, { type: 'turn.finished' }>> = {}): void {
    this.emit(sessionId, { type: 'turn.finished', turnId, reason: 'end_turn', changeIds: [], undoable: false, ...extra });
  }

  setStreamState(sessionId: string, state: StreamState): void {
    for (const stream of this.streams) if (stream.sessionId === sessionId && !stream.handle.closed) stream.options.onState?.(state);
  }

  openStreams(sessionId: string): OpenStream[] {
    return this.streams.filter((stream) => stream.sessionId === sessionId && !stream.handle.closed);
  }

  // ---------------------------------------------------------------- the API

  status(): Promise<AgentStatus> {
    return this.record('status', [], () => structuredClone(this.statusValue));
  }

  verify(): Promise<VerifyResult> {
    return this.record('verify', [], () => this.verifyValue);
  }

  settings(): Promise<AgentSettings> {
    return this.record('settings', [], () => structuredClone(this.settingsValue));
  }

  updateSettings(patch: AgentSettingsPatch): Promise<AgentSettings> {
    return this.record('updateSettings', [patch], () => {
      const { limits, ...rest } = patch;
      this.settingsValue = { ...this.settingsValue, ...rest, limits: { ...this.settingsValue.limits, ...(limits ?? {}) } } as AgentSettings;
      return structuredClone(this.settingsValue);
    });
  }

  mcp(): Promise<McpInfo> {
    return this.record('mcp', [], () => ({ ...this.mcpValue }));
  }

  rotateMcpToken(): Promise<McpInfo> {
    return this.record('rotateMcpToken', [], () => {
      this.mcpValue = { ...this.mcpValue, token: `rotated-${++this.counter}-abcdefghij` };
      return { ...this.mcpValue };
    });
  }

  sessions(): Promise<SessionSummary[]> {
    return this.record('sessions', [], () => this.sessionList.map((session) => ({ ...session })));
  }

  createSession(options: SessionOptions = {}): Promise<SessionDetail> {
    return this.record('createSession', [options], () => ({ ...this.addSession({ title: 'New chat', ...(options.writeMode ? { writeMode: options.writeMode } : {}), ...(options.provider ? { provider: options.provider } : {}) }) }));
  }

  session(id: string): Promise<SessionState> {
    return this.record('session', [id], () => {
      const session = this.sessionList.find((item) => item.id === id);
      if (!session) throw new FakeApiError('ENOENT', 'no such session', 404);
      const pendingChanges = Array.from(this.changes.values()).filter((change) => change.sessionId === id && change.status === 'pending');
      return { session: { ...session }, turns: this.turnsOf.get(id) ?? [], pendingChanges };
    });
  }

  updateSession(id: string, patch: SessionOptions & { title?: string }): Promise<SessionDetail> {
    return this.record('updateSession', [id, patch], () => {
      const session = this.sessionList.find((item) => item.id === id);
      if (!session) throw new FakeApiError('ENOENT', 'no such session', 404);
      Object.assign(session, patch);
      return { ...session };
    });
  }

  deleteSession(id: string): Promise<void> {
    return this.record('deleteSession', [id], () => {
      this.sessionList = this.sessionList.filter((item) => item.id !== id);
    });
  }

  sendTurn(sessionId: string, request: TurnRequest): Promise<{ turnId: string; seq: number }> {
    return this.record('sendTurn', [sessionId, request], () => {
      const { selection, ...context } = request.context ?? {};
      const turnId = this.startTurn(sessionId, request.text, {
        ...(request.command ? { command: request.command } : {}),
        context: { ...context, ...(selection ? { selection: { path: selection.path, fromLine: selection.fromLine, toLine: selection.toLine } } : {}) },
        writeMode: this.sessionList.find((item) => item.id === sessionId)?.writeMode ?? 'ask',
      });
      return { turnId, seq: this.logs.get(sessionId)?.at(-1)?.seq ?? 0 };
    });
  }

  cancelTurn(sessionId: string, turnId: string): Promise<void> {
    return this.record('cancelTurn', [sessionId, turnId], () => {
      this.finishTurn(sessionId, turnId, { reason: 'cancelled' });
    });
  }

  undoTurn(turnId: string, force: boolean = false): Promise<UndoResult> {
    return this.record('undoTurn', [turnId, force], () => {
      const result = this.undoResult ?? { restored: ['Plan.md'], conflicts: [] };
      for (const [sessionId, log] of this.logs) {
        if (log.some((event) => 'turnId' in event && event.turnId === turnId)) this.emit(sessionId, { type: 'turn.undone', turnId, ...result });
      }
      return result;
    });
  }

  change(id: string): Promise<ChangeContents> {
    return this.record('change', [id], () => {
      const change = this.changes.get(id);
      if (!change) throw new FakeApiError('ENOENT', 'no such change', 404);
      return { change: structuredClone(change), files: change.files.map((file) => ({ path: file.path, before: 'before', after: 'after' })) };
    });
  }

  decide(id: string, decision: DecisionRequest): Promise<DecisionResult> {
    return this.record('decide', [id, decision], () => {
      const change = this.changes.get(id);
      if (!change) throw new FakeApiError('ENOENT', 'no such change', 404);
      if (change.status !== 'pending') throw new FakeApiError('EAGENT_NOT_PENDING', 'already decided', 409);
      if (this.decideResult) return this.decideResult;
      if (decision.decision === 'approve') {
        change.status = 'applied';
        this.emit(change.sessionId, { type: 'change.applied', turnId: change.turnId, changeId: id, files: change.files.map((file) => ({ op: file.op, path: file.path })) });
        return { status: 'applied' };
      }
      change.status = 'rejected';
      this.emit(change.sessionId, { type: 'change.rejected', turnId: change.turnId, changeId: id, by: 'user', ...(decision.note ? { note: decision.note } : {}) });
      return { status: 'rejected' };
    });
  }

  undoChange(id: string, force: boolean = false): Promise<UndoResult> {
    return this.record('undoChange', [id, force], () => {
      const change = this.changes.get(id);
      const result = this.undoResult ?? { restored: change ? change.files.map((file) => file.path) : [], conflicts: [] };
      if (change && this.logs.has(change.sessionId)) {
        if (result.restored.length > 0) change.status = 'undone';
        this.emit(change.sessionId, { type: 'change.undone', turnId: change.turnId, changeId: id, ...result });
      }
      return result;
    });
  }

  events(sessionId: string, options: EventStreamOptions): StreamHandle {
    this.calls.push({ method: 'events', args: [sessionId, options.after ?? 0] });
    const handle = {
      lastSeq: options.after ?? 0,
      state: 'open' as StreamState,
      closed: false,
      nudges: 0,
      close(): void {
        this.closed = true;
      },
      nudge(): void {
        this.nudges++;
      },
    };
    const stream: OpenStream = { sessionId, options, handle };
    this.streams.push(stream);
    // Like the server: the stored events after `after` first, then whatever is emitted from now on.
    queueMicrotask(() => {
      if (handle.closed) return;
      if (!this.sessionList.some((session) => session.id === sessionId)) {
        handle.closed = true;
        options.onError?.(new FakeApiError('ENOENT', 'no such session', 404) as never);
        return;
      }
      options.onState?.('open');
      for (const event of this.logs.get(sessionId) ?? []) {
        if (event.seq > (options.after ?? 0) && !handle.closed) {
          handle.lastSeq = event.seq;
          options.onEvent(event);
        }
      }
    });
    return handle;
  }

  async quick(request: QuickRequest, options: { onText(text: string): void; signal?: AbortSignal }): Promise<Extract<QuickEvent, { type: 'done' | 'error' }>> {
    this.calls.push({ method: 'quick', args: [request] });
    await Promise.resolve();
    const failure = this.failures.get('quick');
    if (failure) {
      this.failures.delete('quick');
      throw failure;
    }
    for (const piece of this.quickText) {
      if (options.signal?.aborted) return { type: 'error', code: 'cancelled', message: 'Stopped.' };
      options.onText(piece);
    }
    if (this.quickHold) {
      await Promise.race([this.quickHold, new Promise<void>((resolve) => options.signal?.addEventListener('abort', () => resolve(), { once: true }))]);
      if (options.signal?.aborted) return { type: 'error', code: 'cancelled', message: 'Stopped.' };
    }
    return this.quickFinal;
  }
}

/** The app around the pane, as a recording stand-in. */
export class FakeHost implements AgentHost {
  isPhone = false;
  note: NoteRef | null = { path: 'Projects/Plan.md', name: 'Plan' };
  selected: SelectionRef | null = null;
  existing = new Set<string>(['Projects/Plan.md', 'Plan.md', 'Ideas/A.md']);
  flushed = 0;
  opened: Array<{ path: string; newTab: boolean }> = [];
  copied: string[] = [];
  copyAllowed = true;
  notices: string[] = [];
  settings: Array<{ tab: string; section?: string }> = [];
  confirms: Array<{ title: string; body: string }> = [];
  confirmAnswer = true;
  prompts: Array<{ title: string }> = [];
  promptAnswer: string | null = '';
  menus: MenuEntry[][] = [];
  /** What the note picker returns; `null` closes it without a choice. */
  pick: NoteRef | null = { path: 'Ideas/A.md', name: 'A' };
  picked = 0;
  private listeners = new Set<() => void>();

  activeNote(): NoteRef | null {
    return this.note;
  }

  selection(): SelectionRef | null {
    return this.selected;
  }

  onContextChange(callback: () => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  /** The active note or the selection changed. */
  contextChanged(): void {
    for (const listener of Array.from(this.listeners)) listener();
  }

  async flushSaves(): Promise<void> {
    this.flushed++;
  }

  noteExists(path: string): boolean {
    return this.existing.has(path);
  }

  openNote(path: string, newTab: boolean): void {
    this.opened.push({ path, newTab });
  }

  pickNote(onPick: (note: NoteRef) => void, onClose?: () => void, accept?: (path: string) => boolean): void {
    this.picked++;
    // Like the real picker: a note that is not accepted is not on offer.
    if (this.pick && (!accept || accept(this.pick.path))) onPick(this.pick);
    onClose?.();
  }

  /** The Markdown the pane handed to the renderer, newest last. */
  rendered: string[] = [];

  async renderMarkdown(markdown: string, el: HTMLElement, _owner: Component): Promise<void> {
    this.rendered.push(markdown);
    // Enough of a renderer for the pane's tests: paragraphs, and wikilinks as internal links.
    el.empty();
    for (const paragraph of markdown.split(/\n{2,}/)) {
      const p = el.createEl('p');
      let rest = paragraph;
      for (;;) {
        const match = /\[\[([^\]]+)\]\]/.exec(rest);
        if (!match) break;
        p.appendText(rest.slice(0, match.index));
        p.createEl('a', { cls: 'internal-link', text: match[1] ?? '', attr: { 'data-href': match[1] ?? '', href: match[1] ?? '' } });
        rest = rest.slice(match.index + match[0].length);
      }
      p.appendText(rest);
    }
  }

  codeBlockLanguages(): string[] {
    return ['mermaid', 'dataviewjs'];
  }

  openSettings(tab: 'agent' | 'community-plugins', section?: 'connect'): void {
    this.settings.push({ tab, ...(section ? { section } : {}) });
  }

  async copy(text: string): Promise<boolean> {
    if (!this.copyAllowed) return false;
    this.copied.push(text);
    return true;
  }

  notice(message: string): void {
    this.notices.push(message);
  }

  async confirm(options: { title: string; body: string }): Promise<boolean> {
    this.confirms.push({ title: options.title, body: options.body });
    return this.confirmAnswer;
  }

  async prompt(options: { title: string }): Promise<string | null> {
    this.prompts.push({ title: options.title });
    return this.promptAnswer;
  }

  menu(_at: MouseEvent | HTMLElement, entries: MenuEntry[]): void {
    this.menus.push(entries);
  }
}

/** Let promise callbacks and zero-delay timers run. */
export function settle(ms: number = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
