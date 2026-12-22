// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export class Modal implements O.Modal {
  app!: O.App;
  scope!: O.Scope;
  containerEl!: HTMLElement;
  modalEl!: HTMLElement;
  titleEl!: HTMLElement;
  contentEl!: HTMLElement;
  shouldRestoreSelection!: boolean;
  constructor(app: O.App) {}
  open(): void {
    throw notImplemented('Modal.open');
  }
  onHistoryBack(): void {
    throw notImplemented('Modal.onHistoryBack');
  }
  close(): void {
    throw notImplemented('Modal.close');
  }
  onOpen(): Promise<void> | void {
    throw notImplemented('Modal.onOpen');
  }
  onClose(): void {
    throw notImplemented('Modal.onClose');
  }
  setTitle(title: string): this {
    throw notImplemented('Modal.setTitle');
  }
  setContent(content: string | DocumentFragment): this {
    throw notImplemented('Modal.setContent');
  }
  setCloseCallback(callback: () => any): this {
    throw notImplemented('Modal.setCloseCallback');
  }
}

export abstract class SuggestModal<T> extends Modal implements O.SuggestModal<T> {
  limit!: number;
  emptyStateText!: string;
  inputEl!: HTMLInputElement;
  resultContainerEl!: HTMLElement;
  constructor(app: O.App) {
    super(app);
  }
  setPlaceholder(placeholder: string): void {
    throw notImplemented('SuggestModal.setPlaceholder');
  }
  setInstructions(instructions: O.Instruction[]): void {
    throw notImplemented('SuggestModal.setInstructions');
  }
  onNoSuggestion(): void {
    throw notImplemented('SuggestModal.onNoSuggestion');
  }
  selectSuggestion(value: T, evt: MouseEvent | KeyboardEvent): void {
    throw notImplemented('SuggestModal.selectSuggestion');
  }
  selectActiveSuggestion(evt: MouseEvent | KeyboardEvent): void {
    throw notImplemented('SuggestModal.selectActiveSuggestion');
  }
  abstract getSuggestions(query: string): T[] | Promise<T[]>;
  abstract renderSuggestion(value: T, el: HTMLElement): void;
  abstract onChooseSuggestion(item: T, evt: MouseEvent | KeyboardEvent): void;
}

export abstract class FuzzySuggestModal<T> extends SuggestModal<O.FuzzyMatch<T>> implements O.FuzzySuggestModal<T> {
  getSuggestions(query: string): O.FuzzyMatch<T>[] {
    throw notImplemented('FuzzySuggestModal.getSuggestions');
  }
  renderSuggestion(item: O.FuzzyMatch<T>, el: HTMLElement): void {
    throw notImplemented('FuzzySuggestModal.renderSuggestion');
  }
  onChooseSuggestion(item: O.FuzzyMatch<T>, evt: MouseEvent | KeyboardEvent): void {
    throw notImplemented('FuzzySuggestModal.onChooseSuggestion');
  }
  abstract getItems(): T[];
  abstract getItemText(item: T): string;
  abstract onChooseItem(item: T, evt: MouseEvent | KeyboardEvent): void;
}

export class ConfirmationModal extends Modal implements O.ConfirmationModal {
  buttonContainerEl!: HTMLElement;
  constructor(app: O.App) {
    super(app);
  }
  addClass(cls: string): this {
    throw notImplemented('ConfirmationModal.addClass');
  }
  addCheckbox(label: string, cb: (value: boolean) => any | Promise<any>): this {
    throw notImplemented('ConfirmationModal.addCheckbox');
  }
  addButton(cb: (btn: O.ConfirmationButton) => any): this {
    throw notImplemented('ConfirmationModal.addButton');
  }
  addCancelButton(text?: string): this {
    throw notImplemented('ConfirmationModal.addCancelButton');
  }
}
