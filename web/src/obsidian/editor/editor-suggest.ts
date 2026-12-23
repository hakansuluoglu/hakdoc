// `EditorSuggest<T>` (design/compat/editor.md §4.3): the popup a plugin subclasses to offer
// completions while the user types. The popup itself (element, chooser, scope, placement) comes
// from ui/'s `PopoverSuggest`; this class adds the trigger protocol the suggest manager drives.
import type * as O from 'obsidian';
import { asInternal } from '../internal';
import type { PopoverSuggestInternal } from '../ui/internal';
import { PopoverSuggest } from '../ui/suggest';

interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export abstract class EditorSuggest<T> extends PopoverSuggest<T> implements O.EditorSuggest<T> {
  context: O.EditorSuggestContext | null;
  limit: number;
  /** Counts suggestion requests, so that a slow promise cannot overwrite a newer result. */
  suggestRequest: number;

  constructor(app: O.App) {
    super(app);
    this.context = null;
    this.limit = 100;
    this.suggestRequest = 0;
    // A press inside the popup must not move the focus out of the editor.
    this.popover.suggestEl?.addEventListener?.('mousedown', (evt: Event) => evt.preventDefault());
  }

  /** This object seen with the base members the public typings do not declare. */
  private get popover(): PopoverSuggestInternal<T> {
    return this as unknown as PopoverSuggestInternal<T>;
  }

  setInstructions(instructions: O.Instruction[]): void {
    const { suggestEl } = this.popover;
    if (!suggestEl) return;
    let container = suggestEl.querySelector<HTMLElement>(':scope > .prompt-instructions');
    if (!container) {
      container = suggestEl.ownerDocument.createElement('div');
      container.className = 'prompt-instructions';
      suggestEl.appendChild(container);
    }
    container.replaceChildren();
    for (const instruction of instructions) {
      const row = container.appendChild(suggestEl.ownerDocument.createElement('div'));
      row.className = 'prompt-instruction';
      const command = row.appendChild(suggestEl.ownerDocument.createElement('span'));
      command.className = 'prompt-instruction-command';
      command.textContent = instruction.command;
      row.appendChild(suggestEl.ownerDocument.createElement('span')).textContent = instruction.purpose;
    }
  }

  abstract onTrigger(cursor: O.EditorPosition, editor: O.Editor, file: O.TFile | null): O.EditorSuggestTriggerInfo | null;
  abstract getSuggestions(context: O.EditorSuggestContext): T[] | Promise<T[]>;

  /**
   * Called by the suggest manager. Truthy when this suggest claims the cursor position; suggestions
   * are only asked for after typing or while the popup is already open.
   */
  trigger(editor: O.Editor, file: O.TFile | null, typed: boolean): boolean | undefined {
    const from = editor.getCursor('from'), to = editor.getCursor('to');
    if (from.line != to.line || from.ch != to.ch) {
      this.context = null;
      return false;
    }
    const info = this.onTrigger(to, editor, file);
    if (!info) {
      this.context = null;
      return false;
    }
    // `file` is `null` for editors without a file, although the typings say `TFile`.
    const context = { editor, file, start: info.start, end: info.end, query: info.query } as O.EditorSuggestContext;
    this.context = context;
    if (typed || this.popover.isOpen) {
      const request = ++this.suggestRequest;
      const result = this.getSuggestions(context) as T[] | Promise<T[]> | null | undefined;
      if (Array.isArray(result)) {
        this.showSuggestions(result);
      } else if (result && typeof (result as Promise<T[]>).then == 'function') {
        (result as Promise<T[]>).then(
          (list) => {
            // Closed or superseded while the promise was pending.
            if (request != this.suggestRequest || !this.context) return;
            if (!editor.hasFocus()) {
              this.close();
              return;
            }
            if (list) this.showSuggestions(list);
          },
          (error) => console.error(error),
        );
      } else if (!result) {
        return undefined;
      }
    }
    return true;
  }

  /** An empty list closes the popup; otherwise the list (cut to `limit`) is shown under the trigger range. */
  showSuggestions(suggestions: T[]): void {
    if (!suggestions || !suggestions.length) {
      this.close();
      return;
    }
    if (this.limit > 0 && suggestions.length > this.limit) suggestions = suggestions.slice(0, this.limit);
    this.popover.suggestions.setSuggestions(suggestions);
    if (!this.popover.isOpen) this.open();
    this.updatePosition(true);
  }

  /** Re-places the popup under the rectangle from `context.start` to `context.end`. */
  updatePosition(force?: boolean): void {
    const { context } = this;
    if (!context || (!force && !this.popover.isOpen)) return;
    const editor = asInternal(context.editor);
    if (typeof editor.coordsAtPos != 'function') return;
    const start = editor.coordsAtPos(context.start), end = editor.coordsAtPos(context.end);
    const first = start ?? end, last = end ?? start;
    if (!first || !last) return;
    const rect: Rect = {
      left: Math.min(first.left, last.left),
      right: Math.max(first.right, last.right),
      top: Math.min(first.top, last.top),
      bottom: Math.max(first.bottom, last.bottom),
    };
    this.popover.reposition(rect);
  }

  close(): void {
    this.context = null;
    this.suggestRequest++;
    super.close();
  }
}
