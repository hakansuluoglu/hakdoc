// The dialogs and notices of the file manager. Loaded on first use: the logic in file-manager.ts
// (and the tests that run it without a DOM) does not depend on the UI classes.
import type * as O from 'obsidian';
import { Modal } from '../ui/modal';
import { Notice } from '../ui/notice';

export interface Choice<T> {
  label: string;
  value: T;
  /** `cta`: the suggested action; `warning`: a destructive one; `cancel`: the way out. */
  kind?: 'cta' | 'warning' | 'cancel';
}

export interface ChoiceSpec<T> {
  title: string;
  message: string;
  /** Shown as a list under the message (file names, …). */
  items?: string[];
  choices: Array<Choice<T>>;
}

const KIND_CLASS: Record<NonNullable<Choice<unknown>['kind']>, string> = {
  cta: 'mod-cta',
  warning: 'mod-warning',
  cancel: 'mod-cancel',
};

/** A confirmation dialog: title, message, a row of buttons (dom-and-css §7.1). */
export class ChoiceModal<T> extends Modal {
  private spec: ChoiceSpec<T>;
  private settle: (value: T | null) => void;
  private result: T | null;

  constructor(app: O.App, spec: ChoiceSpec<T>, settle: (value: T | null) => void) {
    super(app);
    this.spec = spec;
    this.settle = settle;
    this.result = null;
  }

  onOpen(): void {
    this.containerEl.addClass('mod-confirmation');
    this.setTitle(this.spec.title);
    this.contentEl.createEl('p', { text: this.spec.message });
    if (this.spec.items?.length) {
      const list = this.contentEl.createEl('ul');
      for (const item of this.spec.items) list.createEl('li', { text: item });
    }
    const buttons = this.modalEl.createDiv({ cls: 'modal-button-container' });
    let preferred: HTMLButtonElement | null = null;
    for (const choice of this.spec.choices) {
      const button = buttons.createEl('button', { text: choice.label, cls: choice.kind ? KIND_CLASS[choice.kind] : undefined });
      button.type = 'button';
      button.addEventListener('click', () => {
        this.result = choice.value;
        this.close();
      });
      if (choice.kind === 'cta' || (!preferred && choice.kind === 'warning')) preferred = button;
    }
    // Enter confirms the suggested action; Escape (handled by the modal) dismisses.
    preferred?.focus();
  }

  onClose(): void {
    this.contentEl.empty();
    // Dismissing without pressing a button answers `null`.
    this.settle(this.result);
  }
}

/** Shows a dialog and resolves with the chosen value, or `null` when it was dismissed. */
export function choose<T>(app: O.App, spec: ChoiceSpec<T>): Promise<T | null> {
  return new Promise((resolve) => new ChoiceModal(app, spec, resolve).open());
}

export function notify(message: string): void {
  new Notice(message);
}
