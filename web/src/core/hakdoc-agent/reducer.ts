// The transcript as a reduction over a session's event log (design/agent.md §9.5). Live rendering,
// reopening an old session and following a session from another device all go through `applyEvent`.
import type { AgentEvent, Change, ChangeStatus, FinishReason, LoggedTurnContext, UndoConflict, WriteMode } from '@shared/agent/protocol.ts';

export interface BlockItem {
  kind: 'text' | 'thinking';
  /** `<iteration>.<index>` */
  id: string;
  text: string;
  /** Still streaming. */
  open: boolean;
}

export type ToolStatus = 'running' | 'ok' | 'error' | 'not-run';

export interface ToolItem {
  kind: 'tool';
  /** The call id. */
  id: string;
  name: string;
  iteration: number;
  input?: unknown;
  status: ToolStatus;
  /** One line from the server once the call finished. */
  summary?: string;
  changeId?: string;
}

export interface ChangeItem {
  kind: 'change';
  /** The change id; the record itself is in `TranscriptState.changes`. */
  id: string;
}

export type TurnItem = BlockItem | ToolItem | ChangeItem;

export interface TurnView {
  id: string;
  startedAt: number;
  userText: string;
  command?: string;
  context: LoggedTurnContext;
  model: string;
  writeMode: WriteMode;
  /** Set when the turn is one write an outside agent made over MCP. */
  external?: { client: string };
  items: TurnItem[];
  running: boolean;
  /** The request to the model is being issued again after a dropped stream. */
  retrying: boolean;
  reason?: FinishReason;
  detail?: string;
  undoable: boolean;
  undone: boolean;
  /** What the last undo of the whole turn did. */
  undo?: { restored: string[]; conflicts: UndoConflict[] };
  outputTokens: number;
  outputLimit: number;
}

export interface TranscriptState {
  /** Sequence number of the last event applied. */
  lastSeq: number;
  turns: TurnView[];
  changes: Map<string, Change>;
  /** Session fields changed by `session.updated` events, newest value each. */
  meta: { title?: string; model?: string; writeMode?: WriteMode };
}

export function createTranscript(): TranscriptState {
  return { lastSeq: 0, turns: [], changes: new Map(), meta: {} };
}

function findTurn(state: TranscriptState, turnId: string): TurnView | undefined {
  // Events almost always belong to the last turn.
  for (let index = state.turns.length - 1; index >= 0; index--) {
    const turn = state.turns[index] as TurnView;
    if (turn.id === turnId) return turn;
  }
  return undefined;
}

function findBlock(turn: TurnView, blockId: string): BlockItem | undefined {
  for (let index = turn.items.length - 1; index >= 0; index--) {
    const item = turn.items[index] as TurnItem;
    if (item.kind !== 'tool' && item.kind !== 'change' && item.id === blockId) return item;
  }
  return undefined;
}

function findTool(turn: TurnView, callId: string): ToolItem | undefined {
  return turn.items.find((item): item is ToolItem => item.kind === 'tool' && item.id === callId);
}

function setChangeStatus(state: TranscriptState, changeId: string, status: ChangeStatus, extra: Partial<Change> = {}): void {
  const change = state.changes.get(changeId);
  if (change) state.changes.set(changeId, { ...change, ...extra, status });
}

/**
 * Applies one event. Mutates and returns `state`. Events at or below `lastSeq` were already applied
 * and are ignored, so a replay that overlaps what is on screen is harmless.
 */
export function applyEvent(state: TranscriptState, event: AgentEvent): TranscriptState {
  if (event.seq <= state.lastSeq) {
    // A block's full text is logged when the block closes, numbered as its last delta, so a replay
    // can bring it after events that came while the block was open (an OpenAI-compatible answer
    // keeps its text open while tool calls start). It is always the block's whole text so far.
    if (event.type === 'block.delta' && event.full) {
      const turn = findTurn(state, event.turnId);
      const block = turn ? findBlock(turn, event.blockId) : undefined;
      if (block) block.text = event.text;
    }
    return state;
  }
  state.lastSeq = event.seq;

  if (event.type === 'session.updated') {
    if (event.title !== undefined) state.meta.title = event.title;
    if (event.model !== undefined) state.meta.model = event.model;
    if (event.writeMode !== undefined) state.meta.writeMode = event.writeMode;
    return state;
  }

  if (event.type === 'turn.started') {
    state.turns.push({
      id: event.turnId,
      startedAt: event.ts,
      userText: event.userText,
      ...(event.command ? { command: event.command } : {}),
      context: event.context ?? {},
      model: event.model,
      writeMode: event.writeMode,
      ...(event.external ? { external: event.external } : {}),
      items: [],
      running: true,
      retrying: false,
      undoable: false,
      undone: false,
      outputTokens: 0,
      outputLimit: 0,
    });
    return state;
  }

  const turn = findTurn(state, event.turnId);
  if (!turn) return state;

  switch (event.type) {
    case 'block.start':
      turn.retrying = false;
      turn.items.push({ kind: event.kind, id: event.blockId, text: '', open: true });
      break;
    case 'block.delta': {
      let block = findBlock(turn, event.blockId);
      if (!block) {
        // Joined in the middle of a block (its `block.start` was before the replay point).
        block = { kind: 'text', id: event.blockId, text: '', open: true };
        turn.items.push(block);
      }
      block.text = event.full ? event.text : block.text + event.text;
      break;
    }
    case 'block.stop': {
      const block = findBlock(turn, event.blockId);
      if (!block) break;
      block.open = false;
      // A thinking block without a summary says nothing.
      if (block.kind === 'thinking' && block.text.trim() === '') turn.items.splice(turn.items.indexOf(block), 1);
      break;
    }
    case 'tool.started':
      turn.retrying = false;
      turn.items.push({ kind: 'tool', id: event.callId, name: event.name, iteration: event.iteration, status: 'running' });
      break;
    case 'tool.input': {
      const tool = findTool(turn, event.callId);
      if (tool) tool.input = event.input;
      else turn.items.push({ kind: 'tool', id: event.callId, name: event.name, iteration: 0, input: event.input, status: 'running' });
      break;
    }
    case 'tool.finished': {
      const tool = findTool(turn, event.callId);
      if (!tool) break;
      tool.status = event.ok ? 'ok' : 'error';
      tool.summary = event.summary;
      if (event.changeId) tool.changeId = event.changeId;
      break;
    }
    case 'change.proposed':
      state.changes.set(event.change.id, event.change);
      if (!turn.items.some((item) => item.kind === 'change' && item.id === event.change.id)) turn.items.push({ kind: 'change', id: event.change.id });
      {
        // The card stands for the call from here on.
        const tool = findTool(turn, event.change.callId);
        if (tool) tool.changeId = event.change.id;
      }
      break;
    case 'change.applied':
      setChangeStatus(state, event.changeId, 'applied');
      break;
    case 'change.rejected':
      setChangeStatus(state, event.changeId, 'rejected', {
        ...(event.note ? { note: event.note } : {}),
        ...(event.by === 'timeout' ? { error: 'timeout' } : event.by === 'cancel' ? { error: 'cancel' } : {}),
      });
      break;
    case 'change.failed':
      setChangeStatus(state, event.changeId, event.status, { error: event.error });
      break;
    case 'change.undone':
      // With conflicts and no file restored the change is still in place.
      if (event.restored.length > 0 || event.conflicts.length === 0) setChangeStatus(state, event.changeId, 'undone');
      break;
    case 'usage':
      turn.outputTokens = event.turnOutputTokens;
      turn.outputLimit = event.turnOutputLimit;
      break;
    case 'turn.retrying': {
      // That iteration is issued again and reuses the same ids: drop what it produced so far.
      const prefix = `${event.iteration}.`;
      turn.items = turn.items.filter((item) => {
        if (item.kind === 'tool') return item.iteration !== event.iteration;
        if (item.kind === 'change') return true;
        return !item.id.startsWith(prefix);
      });
      turn.retrying = true;
      break;
    }
    case 'turn.finished':
      turn.running = false;
      turn.retrying = false;
      turn.reason = event.reason;
      if (event.detail !== undefined) turn.detail = event.detail;
      turn.undoable = event.undoable;
      for (const item of turn.items) {
        if (item.kind === 'tool') {
          // No `tool.finished`: the response ended on another stop reason and the call never ran.
          if (item.status === 'running') item.status = 'not-run';
        } else if (item.kind !== 'change') {
          item.open = false;
        }
      }
      // A change still pending when its turn ends was never decided (a restart, a cancel).
      for (const item of turn.items) {
        if (item.kind !== 'change') continue;
        if (state.changes.get(item.id)?.status === 'pending') setChangeStatus(state, item.id, 'failed', { error: event.detail ?? event.reason });
      }
      break;
    case 'turn.undone':
      turn.undo = { restored: event.restored, conflicts: event.conflicts };
      if (event.conflicts.length === 0) {
        turn.undone = true;
        turn.undoable = false;
        for (const item of turn.items) {
          if (item.kind === 'change' && state.changes.get(item.id)?.status === 'applied') setChangeStatus(state, item.id, 'undone');
        }
      }
      break;
  }
  return state;
}

/** The turn that is running, if any. */
export function runningTurn(state: TranscriptState): TurnView | null {
  const last = state.turns[state.turns.length - 1];
  return last && last.running ? last : null;
}

/** Changes waiting for the user's decision, oldest first. */
export function pendingChanges(state: TranscriptState): Change[] {
  const turn = runningTurn(state);
  if (!turn) return [];
  const pending: Change[] = [];
  for (const item of turn.items) {
    if (item.kind !== 'change') continue;
    const change = state.changes.get(item.id);
    if (change?.status === 'pending') pending.push(change);
  }
  return pending;
}

/** The latest turn whose file changes can still be reverted as a whole. */
export function lastUndoableTurn(state: TranscriptState): TurnView | null {
  for (let index = state.turns.length - 1; index >= 0; index--) {
    const turn = state.turns[index] as TurnView;
    if (turn.running) continue;
    const statuses = turn.items.filter((item) => item.kind === 'change').map((item) => state.changes.get(item.id)?.status ?? '');
    // Nothing is left to revert once every change of the turn was undone one by one.
    const left = statuses.length === 0 || statuses.includes('applied');
    if (turn.undoable && !turn.undone && left) return turn;
    // Only the latest turn that changed files can be undone as a whole.
    if (statuses.some((status) => status === 'applied' || status === 'undone')) return null;
  }
  return null;
}
