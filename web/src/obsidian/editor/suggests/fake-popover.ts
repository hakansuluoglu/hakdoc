// Test stand-in for ui/'s `PopoverSuggest`, which is another owner's and only a throwing skeleton in
// this branch. It has the members `EditorSuggest` builds on (ui/internal.ts `PopoverSuggestInternal`)
// with the smallest behaviour that makes them observable. Used through `vi.mock('…/ui/suggest')`.
import type * as O from 'obsidian';
import { Scope } from '../../base/keymap';

interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export abstract class PopoverSuggest<T> {
  app: O.App;
  scope: O.Scope;
  suggestEl: HTMLElement;
  suggestInnerEl: HTMLElement;
  suggestions: { values: T[]; setSuggestions(values: T[]): void };
  isOpen: boolean;
  /** What `reposition` was last called with. */
  lastRect: Rect | null;
  opens: number;
  closes: number;

  constructor(app: O.App, scope?: O.Scope) {
    this.app = app;
    this.scope = scope ?? new Scope((app as unknown as { scope?: O.Scope }).scope);
    this.suggestEl = createDiv({ cls: 'suggestion-container' });
    this.suggestInnerEl = this.suggestEl.createDiv({ cls: 'suggestion' });
    this.isOpen = false;
    this.lastRect = null;
    this.opens = 0;
    this.closes = 0;
    this.suggestions = {
      values: [],
      setSuggestions: (values: T[]) => {
        this.suggestions.values = values;
        this.suggestInnerEl.empty();
        for (const value of values) this.renderSuggestion(value, this.suggestInnerEl.createDiv({ cls: 'suggestion-item' }));
      },
    };
  }

  onHistoryBack(): void {}

  open(): void {
    this.opens++;
    this.isOpen = true;
    document.body.appendChild(this.suggestEl);
  }

  close(): void {
    this.closes++;
    this.isOpen = false;
    this.suggestEl.detach();
  }

  reposition(rect: Rect): void {
    this.lastRect = rect;
  }

  abstract renderSuggestion(value: T, el: HTMLElement): void;
  abstract selectSuggestion(value: T, evt: MouseEvent | KeyboardEvent): void;
}

export abstract class AbstractInputSuggest<T> extends PopoverSuggest<T> {}
