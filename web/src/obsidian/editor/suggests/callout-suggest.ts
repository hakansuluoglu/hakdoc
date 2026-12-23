// Built-in suggest for the type of a callout: `> [!`.
import type * as O from 'obsidian';
import { prepareFuzzySearch } from '../../base/search';
import { EditorSuggest } from '../editor-suggest';
import { renderRow, textAfter, textBefore } from './shared';

/** The built-in callout types, aliases included (design/compat/dom-and-css.md §5.2). */
export const CALLOUT_TYPES: readonly string[] = [
  'note',
  'abstract',
  'summary',
  'tldr',
  'info',
  'todo',
  'important',
  'tip',
  'hint',
  'success',
  'check',
  'done',
  'question',
  'help',
  'faq',
  'warning',
  'caution',
  'attention',
  'failure',
  'fail',
  'missing',
  'danger',
  'error',
  'bug',
  'example',
  'quote',
  'cite',
];

const TRIGGER_RE = /^\s*(?:>\s*)+\[!([^\]\s]*)$/;

export interface CalloutSuggestion {
  type: string;
  score: number;
  matches: O.SearchMatches | null;
}

export class CalloutSuggest extends EditorSuggest<CalloutSuggestion> {
  constructor(app: O.App) {
    super(app);
  }

  onTrigger(cursor: O.EditorPosition, editor: O.Editor, _file?: O.TFile | null): O.EditorSuggestTriggerInfo | null {
    const before = textBefore(editor, cursor);
    const m = TRIGGER_RE.exec(before);
    if (!m) return null;
    const query = m[1]!;
    // The range starts at the `[`, so that selecting rewrites the whole marker.
    return { start: { line: cursor.line, ch: before.length - query.length - 2 }, end: cursor, query };
  }

  getSuggestions(context: O.EditorSuggestContext): CalloutSuggestion[] {
    const query = context.query;
    if (!query) return CALLOUT_TYPES.map((type) => ({ type, score: 0, matches: null }));
    const fuzzy = prepareFuzzySearch(query);
    const out: CalloutSuggestion[] = [];
    for (const type of CALLOUT_TYPES) {
      const match = fuzzy(type);
      // A type that starts with what was typed goes before one that merely contains it.
      if (match) out.push({ type, score: match.score + (type.startsWith(query.toLowerCase()) ? 1 : 0), matches: match.matches });
    }
    return out.sort((a, b) => b.score - a.score);
  }

  renderSuggestion(value: CalloutSuggestion, el: HTMLElement): void {
    renderRow(el, { title: value.type, matches: value.matches });
  }

  selectSuggestion(value: CalloutSuggestion, _evt: MouseEvent | KeyboardEvent): void {
    const { context } = this;
    if (!context) return;
    const { editor } = context;
    // Bracket pairing may already have put the closing bracket after the cursor.
    const after = textAfter(editor, context.end);
    const closing = after.startsWith(']') ? (after.startsWith('] ') ? 2 : 1) : 0;
    const text = `[!${value.type}] `;
    editor.transaction({
      changes: [{ from: context.start, to: { line: context.end.line, ch: context.end.ch + closing }, text }],
      selection: { from: { line: context.start.line, ch: context.start.ch + text.length } },
    });
    this.close();
  }
}
