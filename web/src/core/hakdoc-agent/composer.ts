// The message box: text, the context that goes with it (the current note, the selection, mentioned
// notes), the ask / auto switch, and send or stop. Built once and updated in place, so what the user
// has typed survives every re-render of the pane.
import { setIcon } from '@obsidian';
import type { ProviderId, ProviderStatus, TurnContext, WriteMode } from '@shared/agent/protocol.ts';
import type { AgentHost, NoteRef, SelectionRef } from './host';
import { t } from './strings';
import { iconButton } from './ui';

export interface ComposerState {
  /** A turn is running: the send button becomes stop. */
  running: boolean;
  /** Nothing can be sent right now (offline, not caught up). The text stays editable. */
  blocked: boolean;
  writeMode: WriteMode;
  /** The mode cannot be changed at the moment (a turn is running). */
  modeLocked: boolean;
  /** A line of feedback above the input (why the last send failed). */
  error: string | null;
  /** Providers to choose from for a chat that does not exist yet; fewer than two hides the choice. */
  providers: ProviderStatus[];
  provider: ProviderId | null;
}

export interface ComposerCallbacks {
  send(text: string, context: TurnContext): void;
  stop(): void;
  setWriteMode(mode: WriteMode): void;
  setProvider(provider: ProviderId): void;
}

/** `2026-12-23T10:15:00+03:00`: local wall-clock time with the UTC offset, as the server expects. */
export function localIsoTime(date: Date = new Date()): string {
  const pad = (value: number): string => String(Math.abs(Math.trunc(value))).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(offset / 60)}:${pad(offset % 60)}`
  );
}

function timeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

export function linesLabel(selection: { fromLine?: number; toLine?: number }): string {
  if (selection.fromLine === undefined) return t('ctx.selection');
  if (selection.toLine === undefined || selection.toLine === selection.fromLine) return t('ctx.line', { from: selection.fromLine });
  return t('ctx.lines', { from: selection.fromLine, to: selection.toLine });
}

function selectionKey(selection: SelectionRef): string {
  return `${selection.path}:${selection.fromLine}:${selection.toLine}:${selection.text.length}`;
}

export class Composer {
  readonly el: HTMLElement;
  readonly inputEl: HTMLTextAreaElement;
  private readonly host: AgentHost;
  private readonly callbacks: ComposerCallbacks;
  private readonly hidden: (path: string) => boolean;
  private readonly chipsEl: HTMLElement;
  private readonly errorEl: HTMLElement;
  private readonly sendEl: HTMLButtonElement;
  private readonly modeEl: HTMLElement;
  private readonly modeDescEl: HTMLElement;
  private readonly askEl: HTMLButtonElement;
  private readonly autoEl: HTMLButtonElement;
  private readonly providerEl: HTMLSelectElement;
  private state: ComposerState = { running: false, blocked: false, writeMode: 'ask', modeLocked: false, error: null, providers: [], provider: null };
  private mentions: NoteRef[] = [];
  /** The user removed the current-note chip for this message. */
  private noteDropped = false;
  /** The selection the user removed from this message; a different selection counts again. */
  private droppedSelection: string | null = null;
  private chipsSignature = '';
  private readonly stopContext: () => void;

  /**
   * @param hidden Whether a path is kept from the agent (a folder the owner excluded): such a note
   *   is never sent along, and the picker does not offer it.
   */
  constructor(parent: HTMLElement, host: AgentHost, callbacks: ComposerCallbacks, hidden: (path: string) => boolean = () => false) {
    this.host = host;
    this.callbacks = callbacks;
    this.hidden = hidden;
    this.el = parent.createDiv('hakdoc-agent-composer');
    this.errorEl = this.el.createDiv({ cls: 'hakdoc-agent-composer-error', attr: { role: 'alert' } });
    this.chipsEl = this.el.createDiv({ cls: 'hakdoc-agent-chips', attr: { role: 'list', 'aria-label': t('ctx.note') } });

    const box = this.el.createDiv('hakdoc-agent-composer-box');
    this.inputEl = box.createEl('textarea', {
      cls: 'hakdoc-agent-input',
      attr: { rows: '1', 'aria-label': t('composer.label'), placeholder: t('composer.placeholder'), dir: 'auto', enterkeyhint: host.isPhone ? 'enter' : 'send' },
    });
    this.inputEl.addEventListener('input', () => this.onInput());
    this.inputEl.addEventListener('keydown', (evt) => this.onKeydown(evt));

    const row = box.createDiv('hakdoc-agent-composer-row');
    const mention = iconButton(row, 'lucide-at-sign', t('composer.mention'), 'hakdoc-agent-mention-button');
    mention.title = `${t('composer.mention')} (${t('composer.mention.hint')})`;
    mention.addEventListener('click', () => this.pickMention(false));

    this.modeEl = row.createDiv({ cls: 'hakdoc-agent-mode', attr: { role: 'radiogroup', 'aria-label': t('composer.mode') } });
    this.askEl = this.modeButton('ask', t('composer.mode.ask'));
    this.autoEl = this.modeButton('auto', t('composer.mode.auto'));

    this.providerEl = row.createEl('select', { cls: 'dropdown hakdoc-agent-provider', attr: { 'aria-label': t('composer.provider') } });
    this.providerEl.addEventListener('change', () => this.callbacks.setProvider(this.providerEl.value as ProviderId));

    row.createDiv('hakdoc-agent-composer-spacer');
    this.sendEl = row.createEl('button', { cls: 'hakdoc-agent-send mod-cta', attr: { type: 'button' } });
    this.sendEl.addEventListener('click', () => {
      if (this.state.running) this.callbacks.stop();
      else this.submit();
    });

    this.modeDescEl = this.el.createDiv({ cls: 'hakdoc-agent-mode-desc', attr: { id: `hakdoc-agent-mode-desc-${Math.random().toString(36).slice(2, 8)}` } });
    this.modeEl.setAttribute('aria-describedby', this.modeDescEl.id);

    this.stopContext = host.onContextChange(() => this.renderChips());
    this.update(this.state);
  }

  destroy(): void {
    this.stopContext();
  }

  get text(): string {
    return this.inputEl.value;
  }

  setText(text: string): void {
    this.inputEl.value = text;
    this.onInput();
  }

  focus(): void {
    this.inputEl.focus();
  }

  /** Make sure the next message carries the current note (and the selection when there is one). */
  includeContext(): void {
    this.noteDropped = false;
    this.droppedSelection = null;
    this.renderChips();
  }

  addMention(note: NoteRef): void {
    if (!this.mentions.some((item) => item.path === note.path)) this.mentions.push(note);
    this.renderChips();
  }

  update(state: ComposerState): void {
    this.state = state;
    const { inputEl, sendEl } = this;
    inputEl.placeholder = state.blocked ? t('composer.placeholder.offline') : t('composer.placeholder');

    sendEl.empty();
    setIcon(sendEl.createSpan({ attr: { 'aria-hidden': 'true' } }), state.running ? 'lucide-square' : 'lucide-arrow-up');
    const label = state.running ? t('composer.stop') : t('composer.send');
    sendEl.setAttribute('aria-label', label);
    sendEl.title = label;
    sendEl.toggleClass('mod-stop', state.running);
    sendEl.toggleClass('mod-cta', !state.running);
    this.syncSend();

    for (const [button, mode] of [
      [this.askEl, 'ask'],
      [this.autoEl, 'auto'],
    ] as const) {
      const checked = state.writeMode === mode;
      button.setAttribute('aria-checked', String(checked));
      button.toggleClass('is-active', checked);
      button.tabIndex = checked ? 0 : -1;
      button.disabled = state.modeLocked && !checked;
    }
    this.modeEl.toggleClass('mod-auto', state.writeMode === 'auto');
    this.modeDescEl.setText(state.writeMode === 'auto' ? t('composer.mode.auto.desc') : t('composer.mode.ask.desc'));
    this.modeDescEl.toggleClass('mod-auto', state.writeMode === 'auto');
    this.modeEl.title = state.modeLocked ? t('composer.mode.busy') : '';

    const choice = state.providers.length > 1;
    this.providerEl.toggleClass('hakdoc-agent-hidden', !choice);
    if (choice) {
      const signature = state.providers.map((provider) => `${provider.id}:${provider.model ?? ''}`).join('|');
      if (this.providerEl.dataset.signature !== signature) {
        this.providerEl.empty();
        for (const provider of state.providers) {
          this.providerEl.createEl('option', { value: provider.id, text: provider.model ? `${provider.label} · ${provider.model}` : provider.label });
        }
        this.providerEl.dataset.signature = signature;
      }
      if (state.provider) this.providerEl.value = state.provider;
    }

    this.errorEl.setText(state.error ?? '');
    this.errorEl.toggleClass('hakdoc-agent-hidden', !state.error);
    this.renderChips();
  }

  /** The editor's selection, unless the user took exactly this one out of the message. */
  private currentSelection(): SelectionRef | null {
    const selection = this.host.selection();
    return selection && !this.hidden(selection.path) && selectionKey(selection) !== this.droppedSelection ? selection : null;
  }

  /** What would go with a message sent now. */
  context(): TurnContext {
    const note = this.noteDropped ? null : this.host.activeNote();
    const selection = this.currentSelection();
    const context: TurnContext = { localTime: localIsoTime() };
    const zone = timeZone();
    if (zone) context.timeZone = zone;
    if (note && !this.hidden(note.path)) context.activeFile = note.path;
    if (selection) context.selection = selection;
    const mentions = this.mentions.filter((item) => this.host.noteExists(item.path) && !this.hidden(item.path)).map((item) => item.path);
    if (mentions.length > 0) context.mentions = mentions;
    return context;
  }

  /** The message was accepted: clear what belonged to it. */
  sent(): void {
    this.inputEl.value = '';
    this.mentions = [];
    this.noteDropped = false;
    this.droppedSelection = null;
    this.onInput();
    this.renderChips();
  }

  private modeButton(mode: WriteMode, label: string): HTMLButtonElement {
    const button = this.modeEl.createEl('button', { cls: 'hakdoc-agent-mode-option', text: label, attr: { type: 'button', role: 'radio', 'data-mode': mode } });
    button.addEventListener('click', () => {
      if (this.state.writeMode !== mode && !this.state.modeLocked) this.callbacks.setWriteMode(mode);
    });
    button.addEventListener('keydown', (evt) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(evt.key)) return;
      evt.preventDefault();
      const other = mode === 'ask' ? this.autoEl : this.askEl;
      if (other.disabled) return;
      other.focus();
      other.click();
    });
    return button;
  }

  private submit(): void {
    const text = this.inputEl.value.trim();
    if (text === '' || this.state.blocked || this.state.running) return;
    this.callbacks.send(text, this.context());
  }

  private syncSend(): void {
    this.sendEl.disabled = !this.state.running && (this.state.blocked || this.inputEl.value.trim() === '');
  }

  private onInput(): void {
    const { inputEl } = this;
    // Grows with the text up to the height the stylesheet allows.
    inputEl.style.height = 'auto';
    inputEl.style.height = `${inputEl.scrollHeight}px`;
    this.syncSend();
    const caret = inputEl.selectionStart ?? 0;
    if (caret >= 2 && inputEl.value.slice(caret - 2, caret) === '[[') this.pickMention(true);
  }

  private onKeydown(evt: KeyboardEvent): void {
    if (evt.key !== 'Enter' || evt.isComposing) return;
    // On a phone Enter makes a new line and the button sends; with a keyboard Enter sends.
    const send = this.host.isPhone ? evt.metaKey || evt.ctrlKey : !evt.shiftKey;
    if (!send) return;
    evt.preventDefault();
    if (!this.state.running) this.submit();
  }

  /** Opens the note picker. `typed`: the user typed `[[`, which becomes the note's link in the text. */
  private pickMention(typed: boolean): void {
    const { inputEl } = this;
    const caret = inputEl.selectionStart ?? inputEl.value.length;
    this.host.pickNote(
      (note) => {
        this.addMention(note);
        const before = inputEl.value.slice(0, typed ? caret - 2 : caret);
        const after = inputEl.value.slice(caret);
        const link = `[[${note.name}]]`;
        inputEl.value = `${before}${link}${after}`;
        const position = before.length + link.length;
        inputEl.setSelectionRange(position, position);
        this.onInputQuiet();
      },
      () => inputEl.focus(),
      (path) => !this.hidden(path),
    );
  }

  /** Like `onInput` without looking for `[[`: the text was changed by the picker itself. */
  private onInputQuiet(): void {
    this.inputEl.style.height = 'auto';
    this.inputEl.style.height = `${this.inputEl.scrollHeight}px`;
    this.syncSend();
  }

  private chip(label: string, icon: string, title: string, onRemove: () => void, onOpen?: () => void): void {
    const chip = this.chipsEl.createDiv({ cls: 'hakdoc-agent-chip', attr: { role: 'listitem' } });
    const main = chip.createEl('button', { cls: 'hakdoc-agent-chip-main', attr: { type: 'button', 'aria-label': title, title } });
    setIcon(main.createSpan({ cls: 'hakdoc-agent-chip-icon', attr: { 'aria-hidden': 'true' } }), icon);
    main.createSpan({ cls: 'hakdoc-agent-chip-label', text: label, attr: { dir: 'auto' } });
    if (onOpen) main.addEventListener('click', onOpen);
    else main.disabled = true;
    const remove = chip.createEl('button', { cls: 'hakdoc-agent-chip-remove', attr: { type: 'button', 'aria-label': t('composer.chip.remove', { name: label }) } });
    setIcon(remove, 'lucide-x');
    remove.addEventListener('click', onRemove);
  }

  private renderChips(): void {
    const note = this.host.activeNote();
    const selection = this.currentSelection();
    const excluded = !!note && this.hidden(note.path);
    const signature = JSON.stringify([note?.path, this.noteDropped, excluded, selection?.path, selection?.fromLine, selection?.toLine, this.mentions.map((item) => [item.path, this.hidden(item.path)])]);
    if (signature === this.chipsSignature) return;
    this.chipsSignature = signature;
    // Rebuilding the chips must not take the focus away from the input.
    this.chipsEl.empty();
    if (note && excluded) {
      // Shown, so that it is clear why the agent does not know which note this is about.
      const chip = this.chipsEl.createDiv({ cls: 'hakdoc-agent-chip mod-excluded', attr: { role: 'listitem', title: t('composer.chip.excluded', { name: note.name }) } });
      const main = chip.createSpan({ cls: 'hakdoc-agent-chip-main' });
      setIcon(main.createSpan({ cls: 'hakdoc-agent-chip-icon', attr: { 'aria-hidden': 'true' } }), 'lucide-eye-off');
      main.createSpan({ cls: 'hakdoc-agent-chip-label', text: note.name, attr: { dir: 'auto' } });
      main.createSpan({ cls: 'hakdoc-agent-sr', text: t('composer.chip.excluded', { name: note.name }) });
    } else if (note && !this.noteDropped) {
      this.chip(note.name, 'lucide-file-text', t('composer.chip.note', { name: note.name }), () => {
        this.noteDropped = true;
        this.renderChips();
        this.inputEl.focus();
      }, () => this.host.openNote(note.path, false));
    } else if (note) {
      const restore = this.chipsEl.createDiv({ attr: { role: 'listitem' } }).createEl('button', { cls: 'hakdoc-agent-chip-restore', text: t('composer.chip.restore'), attr: { type: 'button' } });
      restore.addEventListener('click', () => {
        this.noteDropped = false;
        this.renderChips();
        this.inputEl.focus();
      });
    }
    if (selection) {
      const lines = linesLabel(selection);
      this.chip(lines, 'lucide-text-select', t('composer.chip.selection', { lines }), () => {
        this.droppedSelection = selectionKey(selection);
        this.renderChips();
        this.inputEl.focus();
      });
    }
    for (const mention of this.mentions) {
      // Excluded after it was added: it will not be sent, so it is not shown as if it were.
      if (this.hidden(mention.path)) continue;
      this.chip(mention.name, 'lucide-link', t('composer.chip.mention', { name: mention.name }), () => {
        this.mentions = this.mentions.filter((item) => item.path !== mention.path);
        this.renderChips();
        this.inputEl.focus();
      }, () => this.host.openNote(mention.path, false));
    }
    this.chipsEl.toggleClass('hakdoc-agent-hidden', this.chipsEl.childElementCount === 0);
  }
}
