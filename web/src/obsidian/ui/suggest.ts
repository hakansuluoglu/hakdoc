// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export abstract class PopoverSuggest<T> implements O.PopoverSuggest<T> {
  app!: O.App;
  scope!: O.Scope;
  constructor(app: O.App, scope?: O.Scope) {}
  onHistoryBack(): void {
    throw notImplemented('PopoverSuggest.onHistoryBack');
  }
  open(): void {
    throw notImplemented('PopoverSuggest.open');
  }
  close(): void {
    throw notImplemented('PopoverSuggest.close');
  }
  abstract renderSuggestion(value: T, el: HTMLElement): void;
  abstract selectSuggestion(value: T, evt: MouseEvent | KeyboardEvent): void;
}

export abstract class AbstractInputSuggest<T> extends PopoverSuggest<T> implements Omit<O.AbstractInputSuggest<T>, 'onSelect'> {
  limit!: number;
  constructor(app: O.App, textInputEl: HTMLInputElement | HTMLDivElement) {
    super(app);
  }
  setValue(value: string): void {
    throw notImplemented('AbstractInputSuggest.setValue');
  }
  getValue(): string {
    throw notImplemented('AbstractInputSuggest.getValue');
  }
  protected abstract getSuggestions(query: string): T[] | Promise<T[]>;
  selectSuggestion(value: T, evt: MouseEvent | KeyboardEvent): void {
    throw notImplemented('AbstractInputSuggest.selectSuggestion');
  }
  onSelect(callback: (value: T, evt: MouseEvent | KeyboardEvent) => any): this {
    throw notImplemented('AbstractInputSuggest.onSelect');
  }
}
