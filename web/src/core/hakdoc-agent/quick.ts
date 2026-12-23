// Quick actions on the editor's selection (continue, summarise, rewrite). The model's text streams
// into a dialog, the dialog shows what would change as a diff, and nothing in the note is touched
// until the owner accepts it.
import { Modal } from '@obsidian';
import type { App, Editor, EditorPosition } from 'obsidian';
import type { QuickRequest } from '@shared/agent/protocol.ts';
import { diffTexts, renderDiff } from './diff';
import type { AgentHost } from './host';
import { toFailure, type AgentApiLike } from './store';
import { t } from './strings';
import { textButton } from './ui';

export type QuickAction = QuickRequest['action'];

const BEFORE_CHARS = 8000;
const AFTER_CHARS = 2000;

type ApplyMode = 'insert' | 'replace';

export interface QuickOptions {
  app: App;
  api: Pick<AgentApiLike, 'quick'>;
  host: AgentHost;
  editor: Editor;
  path: string;
  action: QuickAction;
}

/** What the note looks like around the selection when the dialog opens. */
interface Captured {
  from: EditorPosition;
  to: EditorPosition;
  selection: string;
  before: string;
  after: string;
}

function capture(editor: Editor): Captured {
  const from = editor.getCursor('from');
  const to = editor.getCursor('to');
  const text = editor.getValue();
  const end = editor.posToOffset(to);
  return {
    from,
    to,
    selection: editor.getRange(from, to),
    before: text.slice(Math.max(0, end - BEFORE_CHARS), end),
    after: text.slice(end, end + AFTER_CHARS),
  };
}

/**
 * True when the note still reads as captured around the selection. The selection alone says
 * nothing at a bare cursor, and its line and column point elsewhere once lines came in above.
 */
function stillThere(editor: Editor, captured: Captured): boolean {
  if (editor.getRange(captured.from, captured.to) !== captured.selection) return false;
  const text = editor.getValue();
  const end = editor.posToOffset(captured.to);
  return text.slice(Math.max(0, end - captured.before.length), end) === captured.before && text.slice(end, end + captured.after.length) === captured.after;
}

/** The text that replaces the selection for `mode`, and what it replaces. */
export function plannedEdit(selection: string, result: string, mode: ApplyMode, action: QuickAction): { before: string; after: string } {
  if (mode === 'replace') return { before: selection, after: result };
  // A continuation carries on where the text stops; a summary stands as its own paragraph.
  const glue = action === 'continue' ? (selection === '' || /\s$/.test(selection) || /^\s/.test(result) ? '' : ' ') : selection === '' ? '' : selection.endsWith('\n\n') ? '' : selection.endsWith('\n') ? '\n' : '\n\n';
  return { before: selection, after: `${selection}${glue}${result}` };
}

export class QuickActionModal extends Modal {
  private readonly options: QuickOptions;
  private readonly captured: Captured;
  private mode: ApplyMode;
  private result = '';
  private phase: 'instruction' | 'running' | 'done' | 'failed' = 'running';
  private failure = '';
  private instruction = '';
  private abort: AbortController | null = null;
  private bodyEl!: HTMLElement;
  private liveEl: HTMLElement | null = null;

  constructor(options: QuickOptions) {
    super(options.app);
    this.options = options;
    this.captured = capture(options.editor);
    this.mode = options.action === 'rewrite' ? 'replace' : 'insert';
    if (options.action === 'rewrite') this.phase = 'instruction';
  }

  onOpen(): void {
    this.modalEl.addClass('hakdoc-agent-quick');
    this.setTitle(t(`quick.title.${this.options.action}` as const));
    this.bodyEl = this.contentEl.createDiv('hakdoc-agent-quick-body');
    this.render();
    if (this.phase === 'running') void this.run();
  }

  onClose(): void {
    this.abort?.abort();
    this.abort = null;
  }

  private async run(): Promise<void> {
    const { api, path, action } = this.options;
    const { selection, before, after } = this.captured;
    this.phase = 'running';
    this.result = '';
    this.failure = '';
    this.render();
    const abort = new AbortController();
    this.abort = abort;
    const request: QuickRequest = {
      action,
      path,
      ...(action === 'continue' ? { before, after } : {}),
      ...(action !== 'continue' ? { selection } : {}),
      ...(action === 'rewrite' ? { instruction: this.instruction } : {}),
    };
    try {
      const final = await api.quick(request, {
        signal: abort.signal,
        onText: (text) => {
          this.result += text;
          if (this.liveEl) this.liveEl.setText(this.result);
        },
      });
      if (this.abort !== abort) return;
      if (final.type === 'error' && final.code !== 'cancelled') {
        this.phase = 'failed';
        this.failure = final.message;
      } else {
        this.phase = 'done';
      }
    } catch (error) {
      if (this.abort !== abort) return;
      if (abort.signal.aborted) {
        this.phase = 'done';
      } else {
        this.phase = 'failed';
        const failure = toFailure(error);
        this.failure = failure.code === 'EAGENT_NO_KEY' ? t('quick.no-model') : failure.message;
      }
    }
    this.abort = null;
    this.result = this.result.replace(/\s+$/, '');
    this.render();
  }

  private apply(): void {
    const { editor, host, action } = this.options;
    const { from, to, selection } = this.captured;
    const edit = plannedEdit(selection, this.result, this.mode, action);
    // The note may have changed underneath (typing in another pane, a sync): never write over that.
    if (!stillThere(editor, this.captured)) {
      void host.copy(this.result);
      host.notice(t('quick.moved'));
      this.close();
      return;
    }
    editor.replaceRange(edit.after, from, to);
    this.close();
    editor.focus();
  }

  private render(): void {
    const el = this.bodyEl;
    el.empty();
    this.liveEl = null;
    const { action, host } = this.options;

    if (this.phase === 'instruction') {
      const form = el.createEl('form', { cls: 'hakdoc-agent-quick-form' });
      const label = form.createEl('label', { cls: 'hakdoc-agent-quick-label', text: t('quick.instruction') });
      const input = form.createEl('input', { cls: 'hakdoc-agent-prompt-input', type: 'text', attr: { placeholder: t('quick.instruction.placeholder'), dir: 'auto' } });
      input.id = `hakdoc-agent-quick-${Math.random().toString(36).slice(2, 8)}`;
      label.setAttribute('for', input.id);
      input.value = this.instruction;
      form.createEl('p', { cls: 'hakdoc-agent-faint', text: t('quick.privacy') });
      const buttons = form.createDiv('modal-button-container');
      const run = buttons.createEl('button', { cls: 'mod-cta', text: t('quick.run'), type: 'submit' });
      buttons.createEl('button', { cls: 'mod-cancel', text: t('cancel'), type: 'button' }).addEventListener('click', () => this.close());
      const sync = (): void => {
        run.disabled = input.value.trim() === '';
      };
      input.addEventListener('input', sync);
      sync();
      form.addEventListener('submit', (evt) => {
        evt.preventDefault();
        if (input.value.trim() === '') return;
        this.instruction = input.value.trim();
        void this.run();
      });
      input.focus();
      return;
    }

    if (this.phase === 'running') {
      const status = el.createDiv({ cls: 'hakdoc-agent-turn-status', attr: { role: 'status' } });
      status.createSpan({ cls: 'hakdoc-agent-spinner', attr: { 'aria-hidden': 'true' } });
      status.createSpan({ text: t('quick.working') });
      this.liveEl = el.createDiv({ cls: 'hakdoc-agent-quick-live', text: this.result, attr: { dir: 'auto' } });
      const buttons = el.createDiv('modal-button-container');
      textButton(buttons, t('quick.stop'), { icon: 'lucide-square' }).addEventListener('click', () => this.abort?.abort());
      return;
    }

    if (this.phase === 'failed' || this.result === '') {
      el.createEl('p', { cls: 'hakdoc-agent-inline-error', text: this.phase === 'failed' ? t('quick.failed', { message: this.failure }) : t('quick.empty'), attr: { role: 'alert' } });
      const buttons = el.createDiv('modal-button-container');
      textButton(buttons, t('quick.again'), { icon: 'lucide-rotate-cw', cls: 'mod-cta' }).addEventListener('click', () => void this.run());
      buttons.createEl('button', { cls: 'mod-cancel', text: t('close'), type: 'button' }).addEventListener('click', () => this.close());
      return;
    }

    const { selection } = this.captured;
    if (action === 'summarize' && selection !== '') {
      const modes = el.createDiv({ cls: 'hakdoc-agent-mode', attr: { role: 'radiogroup', 'aria-label': t('quick.result') } });
      for (const mode of ['insert', 'replace'] as const) {
        const option = modes.createEl('button', {
          cls: 'hakdoc-agent-mode-option',
          text: mode === 'insert' ? t('quick.insert') : t('quick.replace'),
          attr: { type: 'button', role: 'radio', 'aria-checked': String(this.mode === mode) },
        });
        option.toggleClass('is-active', this.mode === mode);
        option.addEventListener('click', () => {
          this.mode = mode;
          this.render();
        });
      }
    }
    const edit = plannedEdit(selection, this.result, this.mode, action);
    el.createEl('h3', { cls: 'hakdoc-agent-quick-heading', text: t('quick.result') });
    renderDiff(el, diffTexts(edit.before, edit.after), t('quick.result'));

    const buttons = el.createDiv('modal-button-container');
    const acceptLabel = this.mode === 'replace' ? t('quick.replace') : selection === '' ? t('quick.insert-cursor') : t('quick.insert');
    const accept = textButton(buttons, acceptLabel, { icon: 'lucide-check', cls: 'mod-cta' });
    accept.addEventListener('click', () => this.apply());
    textButton(buttons, t('quick.again'), { icon: 'lucide-rotate-cw' }).addEventListener('click', () => {
      if (action === 'rewrite') {
        this.phase = 'instruction';
        this.render();
      } else {
        void this.run();
      }
    });
    textButton(buttons, t('copy'), { icon: 'lucide-copy' }).addEventListener('click', () => {
      void host.copy(this.result).then((ok) => host.notice(ok ? t('copied') : t('copy-failed')));
    });
    buttons.createEl('button', { cls: 'mod-cancel', text: t('quick.discard'), type: 'button' }).addEventListener('click', () => this.close());
    accept.focus();
  }
}
