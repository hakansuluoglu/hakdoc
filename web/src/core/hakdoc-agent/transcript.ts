// Draws a session's transcript and keeps it in step with the reducer's state: every part of a turn
// is an element with a key and a signature, and only parts whose signature changed are redrawn, so a
// streaming answer does not rebuild the conversation above it.
import { Component, setIcon } from '@obsidian';
import type { Change } from '@shared/agent/protocol.ts';
import { changeCardSignature, renderChangeCard, type ChangeCardUi } from './change-card';
import { linesLabel } from './composer';
import type { AgentHost } from './host';
import { safeMarkdown, stripMarkers } from './safe-markdown';
import { lastUndoableTurn, type BlockItem, type ToolItem, type TranscriptState, type TurnView } from './reducer';
import { hasString, t, type StringKey } from './strings';
import { baseName, copyButton, shortTime, textButton } from './ui';

export interface TurnUi {
  busy?: boolean;
  message?: string;
  conflict?: boolean;
}

export interface TranscriptUi {
  cards: Map<string, ChangeCardUi>;
  turns: Map<string, TurnUi>;
  showThinking: boolean;
  /** Decisions and follow-ups can be sent (online, and the session can continue). */
  interactive: boolean;
  /** The record of an outside agent: no follow-ups, undo per change only. */
  external: boolean;
}

export interface TranscriptCallbacks {
  approve(change: Change): void;
  approveAll(change: Change): void;
  reject(change: Change): void;
  undoChange(change: Change, force: boolean): void;
  undoTurn(turn: TurnView, force: boolean): void;
  retry(turn: TurnView): void;
  resume(turn: TurnView): void;
  newChat(): void;
}

interface Slot {
  el: HTMLElement;
  sig: string;
  /** Owner of what `MarkdownRenderer` put on screen. */
  child: Component | null;
  /** Counts renders, so a slow one that finishes late is dropped. */
  seq: number;
  /** Whether the user opened the element's details. */
  open: boolean;
}

interface Entry {
  key: string;
  sig: string;
  cls: string;
  build(slot: Slot): void;
}

const TOOL_ICON: Record<string, string> = {
  list_files: 'lucide-folder-tree',
  read_note: 'lucide-file-text',
  search_vault: 'lucide-search',
  get_note_info: 'lucide-info',
  write_note: 'lucide-file-plus',
  edit_note: 'lucide-file-pen',
  append_to_note: 'lucide-file-plus',
  append_to_daily_note: 'lucide-calendar-plus',
  move_path: 'lucide-folder-input',
};

function inputField(input: unknown, name: string): string | null {
  if (!input || typeof input !== 'object') return null;
  const value = (input as Record<string, unknown>)[name];
  return typeof value === 'string' && value !== '' ? value : null;
}

/** One line for a step that is still running, from what is known of its input. */
function runningLabel(tool: ToolItem): string {
  const target = inputField(tool.input, 'path') ?? inputField(tool.input, 'query') ?? inputField(tool.input, 'folder') ?? inputField(tool.input, 'from');
  return t('tool.running', { name: target ? `${tool.name} (${target})` : tool.name });
}

/** The input as readable JSON; long strings arrive as `{ "$omitted": n }` and are said in words. */
function formatInput(input: unknown): string {
  return JSON.stringify(
    input,
    (_key, value: unknown) => {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const omitted = (value as { $omitted?: unknown }).$omitted;
        if (typeof omitted === 'number' && Object.keys(value).length === 1) return t('tool.omitted', { count: omitted });
      }
      return value;
    },
    2,
  );
}

export function endMessage(turn: TurnView): string | null {
  switch (turn.reason) {
    case undefined:
    case 'end_turn':
      return null;
    case 'cancelled':
      return t('end.cancelled');
    case 'budget_exhausted':
      return turn.outputLimit > 0 ? t('end.budget', { limit: turn.outputLimit.toLocaleString() }) : t('end.budget.plain');
    case 'iteration_limit':
      return t('end.iterations');
    case 'max_tokens':
      return t('end.max-tokens');
    case 'refusal':
      return turn.detail ? `${t('end.refusal')} (${turn.detail})` : t('end.refusal');
    case 'context_full':
      return t('end.context-full');
    case 'error': {
      const detail = turn.detail ?? '';
      const api = /^api_(\d+)$/.exec(detail);
      // The provider's own "too many requests" answer reads better as what it is.
      if (api && api[1] === '429') return t('end.error.rate_limited');
      if (api) return t('end.error.api', { status: api[1] as string });
      const key = `end.error.${detail}`;
      if (hasString(key)) return t(key as StringKey);
      return t('end.error.other', { detail: detail || 'unknown' });
    }
  }
}

type FollowUp = 'resume' | 'retry' | 'new-chat' | null;

function followUp(turn: TurnView): FollowUp {
  switch (turn.reason) {
    case 'budget_exhausted':
    case 'iteration_limit':
    case 'max_tokens':
      return 'resume';
    case 'refusal':
    case 'error':
      return turn.detail === 'invalid_api_key' || turn.detail === 'permission_denied' ? null : 'retry';
    case 'context_full':
      return 'new-chat';
    default:
      return null;
  }
}

/** The answer of a turn as plain Markdown, for copying. */
function answerText(turn: TurnView): string {
  return turn.items
    .filter((item): item is BlockItem => item.kind === 'text')
    .map((item) => item.text.trim())
    .filter(Boolean)
    .join('\n\n');
}

export class TranscriptView {
  readonly el: HTMLElement;
  private readonly host: AgentHost;
  private readonly callbacks: TranscriptCallbacks;
  private readonly scrollEl: HTMLElement;
  private readonly slots = new Map<string, Slot>();
  private stick = true;

  constructor(parent: HTMLElement, scrollEl: HTMLElement, host: AgentHost, callbacks: TranscriptCallbacks) {
    this.host = host;
    this.callbacks = callbacks;
    this.scrollEl = scrollEl;
    this.el = parent.createDiv({ cls: 'hakdoc-agent-transcript', attr: { role: 'log', 'aria-live': 'off' } });
    // Links in answers open notes; the renderer leaves activation to whoever shows the result.
    this.el.addEventListener('click', (evt) => {
      const link = evt.target instanceof Element ? evt.target.closest('a.internal-link') : null;
      if (!link || !this.el.contains(link)) return;
      evt.preventDefault();
      const target = link.getAttribute('data-href') ?? link.getAttribute('href') ?? '';
      if (target) this.host.openNote(target, evt.metaKey || evt.ctrlKey);
    });
  }

  destroy(): void {
    for (const slot of this.slots.values()) slot.child?.unload();
    this.slots.clear();
    this.el.remove();
  }

  private nearBottom(): boolean {
    const el = this.scrollEl;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  }

  private scrollToEnd(): void {
    this.scrollEl.scrollTop = this.scrollEl.scrollHeight;
  }

  /** Scroll so that `changeId`'s card is in view and put the focus on its first button. */
  reveal(changeId: string): void {
    const card = this.el.querySelector<HTMLElement>(`[data-change-id="${changeId}"]`);
    if (!card) return;
    card.scrollIntoView({ block: 'nearest' });
    card.querySelector<HTMLElement>('button:not([disabled])')?.focus({ preventScroll: true });
  }

  sync(state: TranscriptState, ui: TranscriptUi): void {
    this.stick = this.nearBottom();
    // A button that was just pressed (approve, undo) is redrawn with the part it belongs to: the
    // keyboard focus must stay on that part instead of falling back to the page.
    const active = this.el.ownerDocument.activeElement;
    const focusedKey = active instanceof HTMLElement && this.el.contains(active) ? (active.closest('[data-key]')?.getAttribute('data-key') ?? null) : null;
    const entries = this.entries(state, ui);
    const keep = new Set<string>();
    let previous: Element | null = null;
    for (const entry of entries) {
      keep.add(entry.key);
      let slot = this.slots.get(entry.key);
      if (!slot) {
        slot = { el: createDiv({ cls: entry.cls, attr: { 'data-key': entry.key } }), sig: '', child: null, seq: 0, open: false };
        this.slots.set(entry.key, slot);
      }
      // Keep the document order equal to the event order (a retried step removes parts in the middle).
      const expected: Element | null = previous ? previous.nextElementSibling : this.el.firstElementChild;
      if (slot.el !== expected) this.el.insertBefore(slot.el, expected);
      if (slot.sig !== entry.sig) {
        slot.sig = entry.sig;
        entry.build(slot);
      }
      previous = slot.el;
    }
    for (const [key, slot] of this.slots) {
      if (keep.has(key)) continue;
      slot.child?.unload();
      slot.el.remove();
      this.slots.delete(key);
    }
    this.el.setAttribute('aria-busy', String(state.turns.some((turn) => turn.running)));
    if (focusedKey) {
      const now = this.el.ownerDocument.activeElement;
      if (!(now instanceof HTMLElement) || !this.el.contains(now)) {
        const slot = this.slots.get(focusedKey);
        const target = slot?.el.querySelector<HTMLElement>('button:not([disabled]), summary, [tabindex="0"]');
        if (target) target.focus({ preventScroll: true });
        else if (slot) {
          slot.el.setAttribute('tabindex', '-1');
          slot.el.focus({ preventScroll: true });
        }
      }
    }
    if (this.stick) this.scrollToEnd();
  }

  private entries(state: TranscriptState, ui: TranscriptUi): Entry[] {
    const entries: Entry[] = [];
    const undoable = ui.external ? null : lastUndoableTurn(state);
    const last = state.turns[state.turns.length - 1];
    for (const turn of state.turns) {
      entries.push({ key: `${turn.id}/head`, sig: 'head', cls: 'hakdoc-agent-turn-head', build: (slot) => this.buildHead(slot, turn) });
      for (const item of turn.items) {
        if (item.kind === 'tool') {
          // A write shows as its change card; the step line would only repeat the card's title.
          if (item.changeId && state.changes.has(item.changeId)) continue;
          entries.push({
            key: `${turn.id}/tool/${item.id}`,
            sig: `${item.status}|${item.summary ?? ''}|${item.input === undefined ? 0 : 1}`,
            cls: 'hakdoc-agent-step',
            build: (slot) => this.buildTool(slot, item),
          });
        } else if (item.kind === 'change') {
          const change = state.changes.get(item.id);
          const interactive = ui.interactive || ui.external;
          entries.push({
            key: `${turn.id}/change/${item.id}`,
            sig: changeCardSignature(change, ui.cards.get(item.id), interactive),
            cls: 'hakdoc-agent-step',
            build: (slot) => this.buildChange(slot, change, ui, interactive),
          });
        } else if (item.kind === 'thinking') {
          if (!ui.showThinking) continue;
          entries.push({
            key: `${turn.id}/block/${item.id}`,
            sig: `${item.open ? 'open' : 'done'}|${item.text.length}`,
            cls: 'hakdoc-agent-step',
            build: (slot) => this.buildThinking(slot, item),
          });
        } else {
          entries.push({
            key: `${turn.id}/block/${item.id}`,
            sig: `${item.open ? 'open' : 'done'}|${item.text.length}`,
            cls: 'hakdoc-agent-answer',
            build: (slot) => this.buildText(slot, item),
          });
        }
      }
      if (turn.running) {
        const waiting = turn.items.some((item) => item.kind === 'change' && state.changes.get(item.id)?.status === 'pending');
        const active = turn.items.some((item) => (item.kind === 'tool' ? item.status === 'running' : item.kind !== 'change' && item.open));
        const kind = turn.retrying ? 'retrying' : waiting || active ? 'none' : 'working';
        if (kind !== 'none') {
          entries.push({ key: `${turn.id}/status`, sig: kind, cls: 'hakdoc-agent-turn-status', build: (slot) => this.buildStatus(slot, kind) });
        }
      } else if (!turn.external) {
        const turnUi = ui.turns.get(turn.id);
        const canUndo = undoable === turn;
        const isLast = turn === last;
        entries.push({
          key: `${turn.id}/end`,
          sig: [turn.reason, turn.detail, turn.undone, canUndo, isLast, ui.interactive, turnUi?.busy, turnUi?.message, turnUi?.conflict, turn.outputTokens].join('|'),
          cls: 'hakdoc-agent-turn-end',
          build: (slot) => this.buildEnd(slot, turn, ui, canUndo, isLast),
        });
      }
    }
    return entries;
  }

  private buildHead(slot: Slot, turn: TurnView): void {
    const el = slot.el;
    el.empty();
    if (turn.external) {
      el.addClass('mod-external');
      setIcon(el.createSpan({ cls: 'hakdoc-agent-turn-icon', attr: { 'aria-hidden': 'true' } }), 'lucide-plug');
      el.createSpan({ cls: 'hakdoc-agent-turn-who', text: t('turn.external', { client: turn.external.client }) });
      el.createSpan({ cls: 'hakdoc-agent-turn-time', text: shortTime(turn.startedAt) });
      return;
    }
    const bubble = el.createDiv({ cls: 'hakdoc-agent-user', attr: { role: 'group', 'aria-label': t('turn.you') } });
    const commandKey = `turn.command.${turn.command ?? ''}`;
    const text = turn.userText !== '' ? turn.userText : hasString(commandKey) ? t(commandKey as StringKey) : (turn.command ?? '');
    bubble.createDiv({ cls: 'hakdoc-agent-user-text', text, attr: { dir: 'auto' } });
    const context = turn.context;
    const chips: Array<{ icon: string; label: string; path: string }> = [];
    if (context.activeFile) chips.push({ icon: 'lucide-file-text', label: baseName(context.activeFile), path: context.activeFile });
    if (context.selection) chips.push({ icon: 'lucide-text-select', label: linesLabel(context.selection), path: context.selection.path });
    for (const mention of context.mentions ?? []) chips.push({ icon: 'lucide-link', label: baseName(mention), path: mention });
    if (chips.length > 0) {
      const chipsEl = bubble.createDiv('hakdoc-agent-chips mod-sent');
      for (const chip of chips) {
        const button = chipsEl.createEl('button', { cls: 'hakdoc-agent-chip-main mod-sent', attr: { type: 'button', 'aria-label': t('change.open', { path: chip.path }) } });
        setIcon(button.createSpan({ cls: 'hakdoc-agent-chip-icon', attr: { 'aria-hidden': 'true' } }), chip.icon);
        button.createSpan({ cls: 'hakdoc-agent-chip-label', text: chip.label, attr: { dir: 'auto' } });
        button.addEventListener('click', (evt) => this.host.openNote(chip.path, evt.metaKey || evt.ctrlKey));
      }
    }
  }

  private buildText(slot: Slot, block: BlockItem): void {
    const seq = ++slot.seq;
    const child = new Component();
    child.load();
    // Rendered off screen and swapped in when ready, so a streaming answer never flashes empty.
    const target = createDiv({ cls: 'hakdoc-agent-text markdown-rendered', attr: { dir: 'auto' } });
    const swap = (): void => {
      if (slot.seq !== seq || !this.slots.has(slot.el.getAttribute('data-key') ?? '')) {
        child.unload();
        return;
      }
      const stick = this.stick || this.nearBottom();
      slot.child?.unload();
      slot.child = child;
      slot.el.replaceChildren(target);
      slot.el.toggleClass('is-streaming', block.open);
      if (stick) this.scrollToEnd();
    };
    // The model's text is not trusted to be harmless Markdown (see safe-markdown.ts).
    const source = safeMarkdown(block.text, this.host.codeBlockLanguages());
    this.host.renderMarkdown(source, target, child).then(
      () => {
        stripMarkers(target);
        swap();
      },
      (error: unknown) => {
        console.error(error);
        target.setText(block.text);
        swap();
      },
    );
  }

  private buildThinking(slot: Slot, block: BlockItem): void {
    const el = slot.el;
    const wasOpen = el.querySelector('details')?.open ?? false;
    el.empty();
    const details = el.createEl('details', { cls: 'hakdoc-agent-thinking' });
    details.open = wasOpen;
    const summary = details.createEl('summary', { cls: 'hakdoc-agent-chip-line' });
    setIcon(summary.createSpan({ cls: 'hakdoc-agent-step-icon', attr: { 'aria-hidden': 'true' } }), 'lucide-brain');
    const firstLine = block.text.trim().split('\n')[0] ?? '';
    summary.createSpan({ cls: 'hakdoc-agent-step-label', text: block.open ? t('turn.thinking') : firstLine || t('turn.thought'), attr: { dir: 'auto' } });
    if (block.open) summary.createSpan({ cls: 'hakdoc-agent-spinner', attr: { 'aria-hidden': 'true' } });
    details.createDiv({ cls: 'hakdoc-agent-thinking-text', text: block.text.trim(), attr: { dir: 'auto' } });
  }

  private buildTool(slot: Slot, tool: ToolItem): void {
    const el = slot.el;
    const wasOpen = el.querySelector('details')?.open ?? false;
    el.empty();
    const label = tool.status === 'running' ? runningLabel(tool) : tool.status === 'not-run' ? t('tool.not-run', { name: tool.name }) : (tool.summary ?? tool.name);
    const fill = (line: HTMLElement): void => {
      setIcon(line.createSpan({ cls: 'hakdoc-agent-step-icon', attr: { 'aria-hidden': 'true' } }), tool.status === 'error' ? 'lucide-circle-alert' : (TOOL_ICON[tool.name] ?? 'lucide-wrench'));
      line.createSpan({ cls: 'hakdoc-agent-step-label', text: label, attr: { dir: 'auto' } });
      if (tool.status === 'running') line.createSpan({ cls: 'hakdoc-agent-spinner', attr: { 'aria-hidden': 'true' } });
    };
    if (tool.input === undefined) {
      fill(el.createDiv({ cls: `hakdoc-agent-chip-line hakdoc-agent-tool mod-${tool.status}` }));
      return;
    }
    const details = el.createEl('details', { cls: `hakdoc-agent-tool mod-${tool.status}` });
    details.open = wasOpen;
    const summary = details.createEl('summary', { cls: 'hakdoc-agent-chip-line', attr: { 'aria-label': `${label}. ${t('tool.toggle')}` } });
    fill(summary);
    const body = details.createDiv('hakdoc-agent-tool-body');
    body.createDiv({ cls: 'hakdoc-agent-faint', text: `${t('tool.input')}: ${tool.name}` });
    body.createEl('pre', { cls: 'hakdoc-agent-code', attr: { tabindex: '0', role: 'group', 'aria-label': `${t('tool.input')}: ${tool.name}` } }).createEl('code', { text: formatInput(tool.input), attr: { dir: 'ltr' } });
  }

  private buildChange(slot: Slot, change: Change | undefined, ui: TranscriptUi, interactive: boolean): void {
    slot.el.empty();
    if (!change) return;
    renderChangeCard(
      slot.el,
      change,
      this.host,
      interactive
        ? {
            ...(ui.external ? {} : { approve: this.callbacks.approve, approveAll: this.callbacks.approveAll, reject: this.callbacks.reject }),
            undo: this.callbacks.undoChange,
          }
        : {},
      ui.cards.get(change.id),
    );
  }

  private buildStatus(slot: Slot, kind: 'working' | 'retrying'): void {
    slot.el.empty();
    slot.el.setAttribute('role', 'status');
    slot.el.createSpan({ cls: 'hakdoc-agent-spinner', attr: { 'aria-hidden': 'true' } });
    slot.el.createSpan({ text: kind === 'retrying' ? t('turn.retrying') : t('turn.working') });
  }

  private buildEnd(slot: Slot, turn: TurnView, ui: TranscriptUi, canUndo: boolean, isLast: boolean): void {
    const el = slot.el;
    el.empty();
    const turnUi = ui.turns.get(turn.id);
    const message = endMessage(turn);
    if (message) {
      const note = el.createDiv({ cls: `hakdoc-agent-end-note mod-${turn.reason ?? 'end_turn'}`, attr: { role: 'status' } });
      setIcon(note.createSpan({ cls: 'hakdoc-agent-step-icon', attr: { 'aria-hidden': 'true' } }), turn.reason === 'cancelled' ? 'lucide-circle-stop' : 'lucide-circle-alert');
      note.createSpan({ text: message, attr: { 'data-detail': turn.detail ?? '' } });
    }
    if (turn.undone) el.createDiv({ cls: 'hakdoc-agent-end-note mod-undone', text: t('end.undone'), attr: { role: 'status' } });

    const actions = el.createDiv('hakdoc-agent-end-actions');
    const next = isLast && ui.interactive ? followUp(turn) : null;
    if (next === 'resume') textButton(actions, t('end.continue'), { icon: 'lucide-play', cls: 'mod-cta' }).addEventListener('click', () => this.callbacks.resume(turn));
    if (next === 'retry') textButton(actions, t('end.retry'), { icon: 'lucide-rotate-cw', cls: 'mod-cta' }).addEventListener('click', () => this.callbacks.retry(turn));
    if (next === 'new-chat') textButton(actions, t('end.new-chat'), { icon: 'lucide-square-pen', cls: 'mod-cta' }).addEventListener('click', () => this.callbacks.newChat());
    if (canUndo) {
      const undo = textButton(actions, turnUi?.conflict ? t('end.undo.force') : t('end.undo'), { icon: 'lucide-undo-2', cls: turnUi?.conflict ? 'mod-warning' : '' });
      undo.disabled = !!turnUi?.busy;
      undo.addEventListener('click', () => this.callbacks.undoTurn(turn, !!turnUi?.conflict));
    }
    const answer = answerText(turn);
    if (answer) copyButton(actions, this.host, () => answer, t('turn.copy'), true);
    if (turn.outputTokens > 0) actions.createSpan({ cls: 'hakdoc-agent-end-tokens', text: t('end.tokens', { count: turn.outputTokens.toLocaleString() }) });
    if (actions.childElementCount === 0) actions.remove();
    el.createDiv({ cls: 'hakdoc-agent-change-feedback', text: turnUi?.message ?? '', attr: { 'aria-live': 'polite', dir: 'auto' } });
  }
}
