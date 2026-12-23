// The CodeMirror-backed `Editor` (design/compat/editor.md §2): a thin wrapper over one `EditorView`.
// The class itself is not part of the `obsidian` module; `view.editor instanceof Editor` holds
// because it extends the exported abstract class.
import {
  cursorCharLeft,
  cursorCharRight,
  cursorDocEnd,
  cursorGroupLeft,
  cursorGroupRight,
  cursorLineDown,
  cursorLineUp,
  deleteLine,
  insertNewlineAndIndent,
  moveLineDown,
  moveLineUp,
  redo,
  undo,
} from '@codemirror/commands';
import {
  ensureSyntaxTree,
  foldCode,
  foldEffect,
  foldable,
  foldedRanges,
  forceParsing,
  getIndentUnit,
  indentString,
  syntaxTree,
  unfoldAll,
  unfoldCode,
  unfoldEffect,
} from '@codemirror/language';
import { EditorSelection, type ChangeSpec, type EditorState, type StateEffect, type Text, type TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type * as O from 'obsidian';
import { tokenClassNodeProp } from './cm/stream-language';
import { Editor } from './editor';
import { addHighlightEffect, highlightField, removeHighlightEffect } from './extensions/highlights';
import type { EditorHighlightRange, EditorInternal, MarkdownEditorComponent } from './internal';

/** `{line, ch}` → document offset, with the clamping rules plugins rely on (editor.md §2.1). */
export function posToOffset(doc: Text, pos: O.EditorPosition): number {
  if (pos.line < 0) return 0;
  if (pos.line >= doc.lines) return doc.length;
  const line = doc.line(pos.line + 1);
  const ch = pos.ch;
  if (!Number.isFinite(ch)) return line.to;
  if (ch < 0) return line.from + Math.max(0, line.length + ch);
  // Not clamped to the line length on purpose: a too-large `ch` spills into the following lines.
  return line.from + ch;
}

/** Document offset → `{line, ch}`, clamped to the document. */
export function offsetToPos(doc: Text, offset: number): O.EditorPosition {
  const clamped = Math.max(0, Math.min(doc.length, offset));
  const line = doc.lineAt(clamped);
  return { line: line.number - 1, ch: clamped - line.from };
}

const QUOTE_PREFIX = /^(?:[ \t]{0,3}>[ \t]?)+/;

function selectedLineStarts(state: EditorState): number[] {
  const starts: number[] = [];
  let last = -1;
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number;
    let end = state.doc.lineAt(range.to).number;
    // A selection that ends at the very start of a line does not include that line.
    if (end > first && range.to == state.doc.line(end).from) end--;
    for (let n = first; n <= end; n++) {
      if (n > last) {
        starts.push(state.doc.line(n).from);
        last = n;
      }
    }
  }
  return starts;
}

/** List-aware indent: one indent unit at the start of every selected line, after any quote markers. */
export function indentMore(view: EditorView): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const unit = indentString(state, getIndentUnit(state));
  const changes: ChangeSpec[] = selectedLineStarts(state).map((from) => {
    const text = state.doc.lineAt(from).text;
    const quote = QUOTE_PREFIX.exec(text);
    return { from: from + (quote ? quote[0].length : 0), insert: unit };
  });
  view.dispatch(state.update({ changes, userEvent: 'input.indent' }));
  return true;
}

/** List-aware outdent: removes up to one indent unit after any quote markers. */
export function indentLess(view: EditorView): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const width = getIndentUnit(state);
  const changes: ChangeSpec[] = [];
  for (const from of selectedLineStarts(state)) {
    const text = state.doc.lineAt(from).text;
    const quote = QUOTE_PREFIX.exec(text);
    const start = quote ? quote[0].length : 0;
    let col = 0, end = start;
    while (end < text.length && col < width) {
      const ch = text.charCodeAt(end);
      if (ch == 9) col += state.tabSize - (col % state.tabSize);
      else if (ch == 32) col++;
      else break;
      end++;
    }
    if (end > start) changes.push({ from: from + start, to: from + end });
  }
  if (!changes.length) return true;
  view.dispatch(state.update({ changes, userEvent: 'delete.dedent' }));
  return true;
}

function goStart(view: EditorView): boolean {
  view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true });
  return true;
}

function foldAllLines(view: EditorView): boolean {
  // Folding needs the whole tree: headings near the end decide where earlier ranges stop.
  forceParsing(view, view.state.doc.length, 5000);
  const { state } = view;
  const effects: StateEffect<unknown>[] = [];
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    const range = foldable(state, line.from, line.to);
    if (range) effects.push(foldEffect.of(range));
  }
  if (effects.length) view.dispatch({ effects });
  return effects.length > 0;
}

const commands: Record<O.EditorCommandName, (view: EditorView) => unknown> = {
  goUp: cursorLineUp,
  goDown: cursorLineDown,
  goLeft: cursorCharLeft,
  goRight: cursorCharRight,
  goStart,
  goEnd: cursorDocEnd,
  goWordLeft: cursorGroupLeft,
  goWordRight: cursorGroupRight,
  indentMore,
  indentLess,
  newlineAndIndent: insertNewlineAndIndent,
  swapLineUp: moveLineUp,
  swapLineDown: moveLineDown,
  deleteLine,
  // Unfold is tried first; fold only if nothing was unfolded.
  toggleFold: (view) => unfoldCode(view) || foldCode(view),
  foldAll: foldAllLines,
  unfoldAll,
};

/** What `getClickableTokenAt` reports. */
export interface ClickableToken {
  type: 'internal-link' | 'external-link' | 'tag' | 'blockid' | 'footref';
  text: string;
  displayText?: string;
  start: O.EditorPosition;
  end: O.EditorPosition;
}

interface FormattingKind {
  open: string;
  close: string;
}

const FORMATTING: Record<string, FormattingKind> = {
  bold: { open: '**', close: '**' },
  italic: { open: '*', close: '*' },
  strikethrough: { open: '~~', close: '~~' },
  highlight: { open: '==', close: '==' },
  code: { open: '`', close: '`' },
  math: { open: '$', close: '$' },
  comment: { open: '%%', close: '%%' },
};

const HIGHLIGHT_EMOJI: Record<string, string> = {
  red: '\u{1F534}',
  orange: '\u{1F7E0}',
  yellow: '\u{1F7E1}',
  green: '\u{1F7E2}',
  blue: '\u{1F535}',
  purple: '\u{1F7E3}',
};

export class CMEditor extends Editor implements EditorInternal {
  /** The `exec` map: command name → CodeMirror command (editor.md §2.4). */
  static commands = commands;

  cm: EditorView;
  editorComponent: MarkdownEditorComponent;
  containerEl: HTMLElement;

  constructor(cm: EditorView, component: MarkdownEditorComponent) {
    super();
    this.cm = cm;
    this.editorComponent = component;
    this.containerEl = cm.dom;
  }

  /** The view that currently has focus: `cm`, or a nested table-cell editor's view. */
  get activeCM(): EditorView {
    return this.editorComponent?.activeCM ?? this.cm;
  }

  init(component: MarkdownEditorComponent): void {
    this.editorComponent = component;
  }

  private get doc(): Text {
    return this.cm.state.doc;
  }

  refresh(): void {
    this.cm.requestMeasure();
  }

  getValue(): string {
    return this.doc.toString();
  }

  setValue(content: string): void {
    this.cm.dispatch({ changes: { from: 0, to: this.doc.length, insert: content } });
  }

  getLine(line: number): string {
    if (line >= this.doc.lines) return '';
    return this.doc.line(line + 1).text;
  }

  lineCount(): number {
    return this.doc.lines;
  }

  lastLine(): number {
    return this.doc.lines - 1;
  }

  getSelection(): string {
    const { main } = this.cm.state.selection;
    return this.doc.sliceString(main.from, main.to);
  }

  getRange(from: O.EditorPosition, to: O.EditorPosition): string {
    const start = this.posToOffset(from), end = this.posToOffset(to);
    if (start > end) return '';
    return this.doc.sliceString(start, end);
  }

  replaceSelection(replacement: string, origin?: string): void {
    this.cm.dispatch(this.cm.state.replaceSelection(replacement), { userEvent: origin });
  }

  replaceRange(replacement: string, from: O.EditorPosition, to?: O.EditorPosition, origin?: string): void {
    const start = this.posToOffset(from);
    const end = to ? this.posToOffset(to) : start;
    this.cm.dispatch({ changes: { from: start, to: end, insert: replacement }, scrollIntoView: true, userEvent: origin });
  }

  getCursor(side: 'from' | 'to' | 'head' | 'anchor' = 'head'): O.EditorPosition {
    const { main } = this.cm.state.selection;
    switch (side) {
      case 'from':
        return this.offsetToPos(main.from);
      case 'to':
        return this.offsetToPos(main.to);
      case 'anchor':
        return this.offsetToPos(main.anchor);
      case 'head':
        return this.offsetToPos(main.head);
      default:
        // Any other string: observed result is `null`.
        return null as unknown as O.EditorPosition;
    }
  }

  listSelections(): O.EditorSelection[] {
    return this.cm.state.selection.ranges.map((range) => ({
      anchor: this.offsetToPos(range.anchor),
      head: this.offsetToPos(range.head),
    }));
  }

  setSelection(anchor: O.EditorPosition, head?: O.EditorPosition): void {
    const a = this.posToOffset(anchor);
    const h = head ? this.posToOffset(head) : a;
    this.cm.dispatch({ selection: { anchor: a, head: h }, scrollIntoView: true });
  }

  // `main` is ignored: the first range is the main one.
  setSelections(ranges: O.EditorSelectionOrCaret[], _main?: number): void {
    const selection = EditorSelection.create(
      ranges.map((range) => {
        const anchor = this.posToOffset(range.anchor);
        return EditorSelection.range(anchor, range.head ? this.posToOffset(range.head) : anchor);
      }),
    );
    this.cm.dispatch({ selection, scrollIntoView: true });
  }

  focus(): void {
    this.activeCM.focus();
  }

  blur(): void {
    this.activeCM.contentDOM.blur();
  }

  hasFocus(): boolean {
    return this.activeCM.hasFocus;
  }

  getScrollInfo(): { top: number; left: number; clientHeight: number; clientWidth: number; height: number; width: number } {
    const el = this.cm.scrollDOM;
    return {
      top: el.scrollTop,
      left: el.scrollLeft,
      clientHeight: el.clientHeight,
      clientWidth: el.clientWidth,
      height: el.offsetHeight,
      width: el.offsetWidth,
    };
  }

  scrollTo(x?: number | null, y?: number | null): void {
    const el = this.cm.scrollDOM;
    el.scroll(x == null ? el.scrollLeft : x, y == null ? el.scrollTop : y);
  }

  scrollIntoView(range: O.EditorRange, center?: boolean): void {
    const from = this.posToOffset(range.from), to = this.posToOffset(range.to);
    this.cm.dispatch({
      effects: EditorView.scrollIntoView(EditorSelection.range(from, to), { y: center ? 'center' : 'nearest' }),
    });
  }

  undo(): void {
    undo(this.cm);
  }

  redo(): void {
    redo(this.cm);
  }

  exec(command: O.EditorCommandName): void {
    // An unknown name throws a TypeError, as observed.
    (CMEditor.commands as Record<string, (view: EditorView) => unknown>)[command]!(this.activeCM);
  }

  transaction(tx: O.EditorTransaction, origin?: string): void {
    const { state } = this.cm;
    const spec: TransactionSpec & { changes?: ChangeSpec[] } = { scrollIntoView: true };
    const changes: ChangeSpec[] = [];
    let selection: EditorSelection | undefined;
    let effects: readonly StateEffect<unknown>[] | undefined;
    if (typeof tx.replaceSelection == 'string') {
      const replaced = state.replaceSelection(tx.replaceSelection);
      changes.push(replaced.changes as ChangeSpec);
      selection = replaced.selection as EditorSelection;
      effects = replaced.effects as readonly StateEffect<unknown>[] | undefined;
    }
    // Positions of `changes` refer to the document before the transaction.
    for (const change of tx.changes ?? []) {
      const from = this.posToOffset(change.from);
      changes.push({ from, to: change.to ? this.posToOffset(change.to) : from, insert: change.text });
    }
    const changeSet = state.changes(changes);
    spec.changes = [changeSet];
    // Positions of the selection refer to the document after the changes.
    const after = changeSet.newLength == state.doc.length && changeSet.empty ? state.doc : changeSet.apply(state.doc);
    const toRange = (range: O.EditorRangeOrCaret): ReturnType<typeof EditorSelection.range> => {
      const anchor = posToOffset(after, range.from);
      return EditorSelection.range(anchor, range.to ? posToOffset(after, range.to) : anchor);
    };
    if (tx.selections) selection = EditorSelection.create(tx.selections.map(toRange));
    else if (tx.selection) selection = EditorSelection.create([toRange(tx.selection)]);
    if (selection) spec.selection = selection;
    if (effects) spec.effects = effects;
    if (origin !== undefined) spec.userEvent = origin;
    this.cm.dispatch(spec);
  }

  wordAt(pos: O.EditorPosition): O.EditorRange | null {
    const range = this.cm.state.wordAt(this.posToOffset(pos));
    return range ? { from: this.offsetToPos(range.from), to: this.offsetToPos(range.to) } : null;
  }

  posToOffset(pos: O.EditorPosition): number {
    return posToOffset(this.doc, pos);
  }

  offsetToPos(offset: number): O.EditorPosition {
    return offsetToPos(this.doc, offset);
  }

  // --- Geometry -------------------------------------------------------------------------------

  coordsAtPos(pos: O.EditorPosition, relativeToScroller?: boolean): { top: number; left: number; bottom: number; right: number } | null {
    const offset = Math.max(0, Math.min(this.doc.length, this.posToOffset(pos)));
    const rect = this.cm.coordsAtPos(offset);
    if (!rect) return null;
    if (!relativeToScroller) return { top: rect.top, left: rect.left, bottom: rect.bottom, right: rect.right };
    const scroller = this.cm.scrollDOM, base = scroller.getBoundingClientRect();
    const dx = scroller.scrollLeft - base.left, dy = scroller.scrollTop - base.top;
    return { top: rect.top + dy, left: rect.left + dx, bottom: rect.bottom + dy, right: rect.right + dx };
  }

  posAtCoords(x: number, y: number): O.EditorPosition | null {
    const offset = this.cm.posAtCoords({ x, y });
    return offset == null ? null : this.offsetToPos(offset);
  }

  posAtMouse(evt: MouseEvent): O.EditorPosition | null {
    return this.posAtCoords(evt.clientX, evt.clientY);
  }

  // --- Highlights -----------------------------------------------------------------------------

  addHighlights(ranges: EditorHighlightRange[], cssClass: string, replaceSameClass?: boolean, unfold?: boolean): void {
    const { state } = this.cm;
    const effects: StateEffect<unknown>[] = [];
    if (replaceSameClass) effects.push(removeHighlightEffect.of(cssClass));
    for (const range of ranges) {
      const from = Math.min(state.doc.length, this.posToOffset(range.from));
      const to = Math.min(state.doc.length, this.posToOffset(range.to));
      // Empty or inverted ranges are skipped.
      if (to <= from) continue;
      effects.push(addHighlightEffect.of({ from, to, cssClass }));
      if (unfold) {
        foldedRanges(state).between(from, to, (foldFrom, foldTo) => {
          effects.push(unfoldEffect.of({ from: foldFrom, to: foldTo }));
        });
      }
    }
    if (effects.length) this.cm.dispatch({ effects });
  }

  removeHighlights(cssClass?: string): void {
    // Nothing to do when the editor is not shown or no matching highlight exists.
    if (!this.cm.dom.isConnected || !this.hasHighlight(cssClass)) return;
    this.cm.dispatch({ effects: removeHighlightEffect.of(cssClass ?? null) });
  }

  hasHighlight(cssClass?: string): boolean {
    const set = this.cm.state.field(highlightField, false);
    if (!set) return false;
    let found = false;
    set.between(0, this.doc.length, (_from, _to, value) => {
      if (cssClass == null || value.spec.class == cssClass) {
        found = true;
        return false;
      }
      return;
    });
    return found;
  }

  // --- Folding --------------------------------------------------------------------------------

  /** Every foldable line as `{from, to}` document offsets of the range it would fold. */
  getAllFoldableLines(): Array<{ line: number; from: number; to: number }> {
    const { state } = this.cm;
    ensureSyntaxTree(state, state.doc.length, 1000);
    const out: Array<{ line: number; from: number; to: number }> = [];
    for (let n = 1; n <= state.doc.lines; n++) {
      const line = state.doc.line(n);
      const range = foldable(state, line.from, line.to);
      if (range) out.push({ line: n - 1, from: range.from, to: range.to });
    }
    return out;
  }

  /** Start offsets of the currently folded ranges. */
  getFoldOffsets(): Set<number> {
    const offsets = new Set<number>();
    foldedRanges(this.cm.state).between(0, this.doc.length, (from) => void offsets.add(from));
    return offsets;
  }

  /** Unfolds the outermost folded ranges. */
  foldLess(): void {
    const { state } = this.cm;
    const effects: StateEffect<unknown>[] = [];
    let covered = -1;
    foldedRanges(state).between(0, state.doc.length, (from, to) => {
      if (from >= covered) {
        effects.push(unfoldEffect.of({ from, to }));
        covered = to;
      }
    });
    if (effects.length) this.cm.dispatch({ effects });
  }

  /** Folds the foldable lines that are not inside an already folded range. */
  foldMore(): void {
    const { state } = this.cm;
    const folded = foldedRanges(state);
    const effects: StateEffect<unknown>[] = [];
    let covered = -1;
    for (const item of this.getAllFoldableLines()) {
      if (item.from < covered) continue;
      let inside = false;
      folded.between(item.from, item.to, (from, to) => {
        if (from <= item.from && to >= item.to) inside = true;
      });
      if (inside) continue;
      effects.push(foldEffect.of({ from: item.from, to: item.to }));
      covered = item.to;
    }
    if (effects.length) this.cm.dispatch({ effects });
  }

  // --- Tokens ---------------------------------------------------------------------------------

  /** Class names of the token covering a document offset, `[]` when the text there is unstyled. */
  private tokenClassesAt(offset: number, side: -1 | 1 = 1): { classes: string[]; from: number; to: number } | null {
    const node = syntaxTree(this.cm.state).resolveInner(offset, side);
    const classes = node.type.prop(tokenClassNodeProp);
    return classes ? { classes: classes.split(' '), from: node.from, to: node.to } : null;
  }

  /** The link, tag or block id under a position, or `null`. */
  getClickableTokenAt(pos: O.EditorPosition): ClickableToken | null {
    const { state } = this.cm;
    const offset = Math.max(0, Math.min(state.doc.length, this.posToOffset(pos)));
    const line = state.doc.lineAt(offset);
    ensureSyntaxTree(state, line.to, 200);
    const tree = syntaxTree(state);
    const tokens: Array<{ classes: string[]; from: number; to: number }> = [];
    tree.iterate({
      from: line.from,
      to: line.to,
      enter(node) {
        const classes = node.type.prop(tokenClassNodeProp);
        if (classes) tokens.push({ classes: classes.split(' '), from: node.from, to: node.to });
      },
    });
    const at = tokens.findIndex((token) => token.from <= offset && token.to >= offset && token.to > token.from);
    if (at < 0) return null;
    const has = (index: number, name: string): boolean => !!tokens[index] && tokens[index]!.classes.includes(name);
    const text = (from: number, to: number): string => state.doc.sliceString(from, to);
    const make = (type: ClickableToken['type'], from: number, to: number, value: string, displayText?: string): ClickableToken => ({
      type,
      text: value,
      displayText,
      start: this.offsetToPos(from),
      end: this.offsetToPos(to),
    });

    // [[target|alias]]: walk out to the brackets.
    if (has(at, 'hmd-internal-link') || has(at, 'formatting-link-start') || has(at, 'formatting-link-end')) {
      let first = at, last = at;
      while (first > 0 && !has(first, 'formatting-link-start')) first--;
      while (last < tokens.length - 1 && !has(last, 'formatting-link-end')) last++;
      if (has(first, 'formatting-link-start') && has(last, 'formatting-link-end') && !has(first, 'footref')) {
        let target = '', alias: string | undefined;
        for (let i = first + 1; i < last; i++) {
          const piece = text(tokens[i]!.from, tokens[i]!.to);
          if (has(i, 'link-alias-pipe')) continue;
          if (has(i, 'link-alias')) alias = (alias ?? '') + piece;
          else target += piece;
        }
        return make('internal-link', tokens[first]!.from, tokens[last]!.to, target, alias);
      }
    }
    // #tag
    if (has(at, 'hashtag')) {
      let first = at, last = at;
      while (first > 0 && !has(first, 'hashtag-begin') && has(first - 1, 'hashtag')) first--;
      while (last < tokens.length - 1 && !has(last, 'hashtag-end') && has(last + 1, 'hashtag')) last++;
      return make('tag', tokens[first]!.from, tokens[last]!.to, text(tokens[first]!.from, tokens[last]!.to));
    }
    // Bare URL or the target of [text](url) / <url>.
    if (has(at, 'url') && !has(at, 'formatting')) {
      let url = text(tokens[at]!.from, tokens[at]!.to).trim();
      // `[text](url "title")`: the title is part of the token.
      if (has(at, 'string')) url = url.replace(/\s+(?:"[^"]*"|'[^']*'|\([^)]*\))$/, '').replace(/^<(.*)>$/, '$1');
      return make(/^(?:[a-z][a-z0-9+.-]*:|www\.)/i.test(url) || url.includes('@') ? 'external-link' : 'internal-link', tokens[at]!.from, tokens[at]!.to, url);
    }
    // The text of [text](url): the target is the `string url` token after it.
    if (has(at, 'link') && !has(at, 'image') && !has(at, 'hmd-footnote')) {
      for (let i = at + 1; i < tokens.length && i < at + 6; i++) {
        if (has(i, 'url') && has(i, 'string') && !has(i, 'formatting')) {
          const url = text(tokens[i]!.from, tokens[i]!.to).trim().replace(/\s+(?:"[^"]*"|'[^']*'|\([^)]*\))$/, '').replace(/^<(.*)>$/, '$1');
          return make(/^(?:[a-z][a-z0-9+.-]*:|www\.)/i.test(url) ? 'external-link' : 'internal-link', tokens[at]!.from, tokens[i]!.to, url, text(tokens[at]!.from, tokens[at]!.to));
        }
        if (!has(i, 'link') && !has(i, 'url')) break;
      }
    }
    if (has(at, 'footref') && !has(at, 'inline-footnote')) {
      let first = at, last = at;
      while (first > 0 && has(first - 1, 'footref') && !has(first, 'formatting-link-start')) first--;
      while (last < tokens.length - 1 && has(last + 1, 'footref') && !has(last, 'formatting-link-end')) last++;
      return make('footref', tokens[first]!.from, tokens[last]!.to, text(tokens[first]!.from, tokens[last]!.to));
    }
    if (has(at, 'blockid')) return make('blockid', tokens[at]!.from, tokens[at]!.to, text(tokens[at]!.from, tokens[at]!.to));
    return null;
  }

  /** A minimal search cursor over the document: literal text or a regular expression. */
  searchCursor(query: string | RegExp): {
    findNext(): boolean;
    findPrevious(): boolean;
    from(): O.EditorPosition | null;
    to(): O.EditorPosition | null;
    replace(text: string, origin?: string): void;
  } {
    let from = -1, to = -1;
    let at = this.posToOffset(this.getCursor('to'));
    const find = (start: number, backwards: boolean): [number, number] | null => {
      const text = this.getValue();
      if (typeof query == 'string') {
        if (!query) return null;
        const index = backwards ? text.lastIndexOf(query, start - query.length) : text.indexOf(query, start);
        return index < 0 || (backwards && start - query.length < 0) ? null : [index, index + query.length];
      }
      const re = new RegExp(query.source, query.flags.includes('g') ? query.flags : query.flags + 'g');
      let found: [number, number] | null = null;
      for (let m = re.exec(text); m; m = re.exec(text)) {
        if (m[0] == '') re.lastIndex++;
        if (backwards) {
          if (m.index + m[0].length > start) break;
          found = [m.index, m.index + m[0].length];
        } else if (m.index >= start) {
          return [m.index, m.index + m[0].length];
        }
      }
      return found;
    };
    return {
      findNext: () => {
        const hit = find(to >= 0 ? to : at, false);
        if (!hit) return false;
        [from, to] = hit;
        return true;
      },
      findPrevious: () => {
        const hit = find(from >= 0 ? from : at, true);
        if (!hit) return false;
        [from, to] = hit;
        at = from;
        return true;
      },
      from: () => (from < 0 ? null : this.offsetToPos(from)),
      to: () => (to < 0 ? null : this.offsetToPos(to)),
      replace: (text: string, origin?: string) => {
        if (from < 0) return;
        this.cm.dispatch({ changes: { from, to, insert: text }, userEvent: origin });
        to = from + text.length;
      },
    };
  }

  // --- Formatting -----------------------------------------------------------------------------

  /** Whether the token at the cursor (or the whole selection) carries a class. */
  private selectionHasToken(name: string): boolean {
    const { main } = this.cm.state.selection;
    const probe = (offset: number, side: -1 | 1): boolean => !!this.tokenClassesAt(offset, side)?.classes.includes(name);
    if (main.empty) return probe(main.head, -1) || probe(main.head, 1);
    return probe(main.from, 1) && probe(main.to, -1);
  }

  isSelectionHighlighted(): boolean {
    return this.selectionHasToken('highlight');
  }

  /**
   * Wraps the selection (every range) in a pair of markers, or removes the pair when the selection
   * is already wrapped: either the markers are selected with it, or they sit right outside it.
   * With a caret, the word under it is used; without a word an empty pair is inserted.
   */
  toggleMarkdownFormatting(kind: string): void {
    const spec = FORMATTING[kind];
    if (!spec) return;
    this.togglePair(spec.open, spec.close);
  }

  private togglePair(open: string, close: string): void {
    const { state } = this.cm;
    const tr = state.changeByRange((range) => {
      let { from, to } = range;
      const doc = state.doc;
      if (range.empty) {
        // A caret between an empty pair removes the pair; before a closing marker steps over it.
        if (doc.sliceString(from - open.length, from) == open && doc.sliceString(from, from + close.length) == close) {
          return {
            changes: { from: from - open.length, to: from + close.length },
            range: EditorSelection.cursor(from - open.length),
          };
        }
        const word = state.wordAt(from);
        if (!word) {
          return {
            changes: { from, insert: open + close },
            range: EditorSelection.cursor(from + open.length),
          };
        }
        from = word.from;
        to = word.to;
      }
      const inner = doc.sliceString(from, to);
      const caretOffset = range.empty ? range.head - from : -1;
      // Markers inside the selection.
      if (inner.length >= open.length + close.length && inner.startsWith(open) && inner.endsWith(close)) {
        const stripped = inner.slice(open.length, inner.length - close.length);
        return {
          changes: { from, to, insert: stripped },
          range: EditorSelection.range(from, from + stripped.length),
        };
      }
      // Markers right outside the selection. For `*` make sure it is not half of a `**` pair.
      const before = doc.sliceString(from - open.length, from), after = doc.sliceString(to, to + close.length);
      const single = open == '*' || open == '_';
      const outerIsDouble = single && doc.sliceString(from - 2, from) == open + open && doc.sliceString(from - 3, from) != open + open + open;
      if (before == open && after == close && !outerIsDouble) {
        return {
          changes: [
            { from: from - open.length, to: from },
            { from: to, to: to + close.length },
          ],
          range: range.empty
            ? EditorSelection.cursor(from - open.length + caretOffset)
            : EditorSelection.range(from - open.length, to - open.length),
        };
      }
      return {
        changes: [
          { from, insert: open },
          { from: to, insert: close },
        ],
        range: range.empty
          ? EditorSelection.cursor(from + open.length + caretOffset)
          : EditorSelection.range(from + open.length, to + open.length),
      };
    });
    this.cm.dispatch(tr, { scrollIntoView: true, userEvent: 'input.format' });
  }

  /** `==text==`, optionally with a colour emoji after the opening marker. */
  toggleHighlight(color?: string): void {
    const emoji = color ? HIGHLIGHT_EMOJI[color] : undefined;
    this.togglePair('==' + (emoji ?? ''), '==');
  }

  toggleComment(): void {
    this.togglePair('%%', '%%');
  }

  /** Removes emphasis, strikethrough, highlight, code and comment markers from the selection. */
  clearMarkdownFormatting(): void {
    const { state } = this.cm;
    const tr = state.changeByRange((range) => {
      let { from, to } = range;
      if (range.empty) {
        const line = state.doc.lineAt(from);
        from = line.from;
        to = line.to;
      }
      const text = state.doc.sliceString(from, to);
      const cleared = text
        .replace(/(\*\*\*|___)(?=\S)([\s\S]*?\S)\1/g, '$2')
        .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
        .replace(/(?<![\\*\w])(\*|_)(?=\S)([^*_\n]*?\S)\1(?![*\w])/g, '$2')
        .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1')
        .replace(/==(?:[\u{1F534}\u{1F7E0}-\u{1F7E3}\u{1F535}\u{1F7E5}-\u{1F7EA}])?(?=\S)([\s\S]*?\S)==/gu, '$1')
        .replace(/(`+)([\s\S]*?)\1/g, '$2')
        .replace(/%%([\s\S]*?)%%/g, '$1');
      if (cleared == text) return { range };
      return {
        changes: { from, to, insert: cleared },
        range: range.empty ? EditorSelection.cursor(Math.min(range.head, from + cleared.length)) : EditorSelection.range(from, from + cleared.length),
      };
    });
    this.cm.dispatch(tr, { userEvent: 'input.format' });
  }

  /** Character ranges of the formatting markers on the selected lines (tokens carrying `formatting`). */
  getFormattingRanges(): O.EditorRange[] {
    const { state } = this.cm;
    const out: O.EditorRange[] = [];
    for (const range of state.selection.ranges) {
      const from = state.doc.lineAt(range.from).from, to = state.doc.lineAt(range.to).to;
      syntaxTree(state).iterate({
        from,
        to,
        enter: (node) => {
          const classes = node.type.prop(tokenClassNodeProp);
          if (classes && classes.split(' ').includes('formatting')) out.push({ from: this.offsetToPos(node.from), to: this.offsetToPos(node.to) });
        },
      });
    }
    return out;
  }

  /** Ranges of highlighted text that intersect the selection. */
  getHighlightSelectionRanges(): O.EditorRange[] {
    const { state } = this.cm;
    const out: O.EditorRange[] = [];
    for (const range of state.selection.ranges) {
      syntaxTree(state).iterate({
        from: range.from,
        to: range.to,
        enter: (node) => {
          const classes = node.type.prop(tokenClassNodeProp);
          if (classes && classes.split(' ').includes('highlight')) out.push({ from: this.offsetToPos(node.from), to: this.offsetToPos(node.to) });
        },
      });
    }
    return out;
  }

  // --- Insertion ------------------------------------------------------------------------------

  /** Surrounds the selection with `open` and `close` and leaves the caret (or selection) inside. */
  insertBlock(open: string, close: string): void {
    const { state } = this.cm;
    const tr = state.changeByRange((range) => ({
      changes: [
        { from: range.from, insert: open },
        { from: range.to, insert: close },
      ],
      range: EditorSelection.range(range.anchor + open.length, range.head + open.length),
    }));
    this.cm.dispatch(tr, { scrollIntoView: true, userEvent: 'input' });
  }

  insertHorizontalRule(): void {
    const cursor = this.getCursor('to');
    const text = this.getLine(cursor.line);
    const lead = text.trim() == '' ? '' : '\n\n';
    this.replaceRange(`${lead}---\n`, { line: cursor.line, ch: text.length }, undefined, 'input');
    const line = cursor.line + (lead ? 3 : 1);
    this.setCursor({ line, ch: 0 });
  }

  /** `[selection](url)`; a selected URL becomes the target instead. */
  insertMarkdownLink(): void {
    const { state } = this.cm;
    const { main } = state.selection;
    const selected = state.doc.sliceString(main.from, main.to);
    const isUrl = /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+$/i.test(selected.trim());
    const insert = isUrl ? `[](${selected.trim()})` : `[${selected}]()`;
    const caret = isUrl ? main.from + 1 : selected ? main.from + insert.length - 1 : main.from + 1;
    this.cm.dispatch({
      changes: { from: main.from, to: main.to, insert },
      selection: { anchor: caret },
      scrollIntoView: true,
      userEvent: 'input',
    });
  }

  /** Adds a numbered reference at the caret and its definition at the end of the note, and moves there. */
  insertFootnote(): void {
    const text = this.getValue();
    let next = 1;
    for (const m of text.matchAll(/\[\^(\d+)\]/g)) next = Math.max(next, Number(m[1]) + 1);
    const { state } = this.cm;
    const at = state.selection.main.to;
    const tail = text.endsWith('\n\n') || text == '' ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    const reference = `[^${next}]`, definition = `${tail}[^${next}]: `;
    this.cm.dispatch({
      changes: [
        { from: at, insert: reference },
        { from: state.doc.length, insert: definition },
      ],
      selection: { anchor: state.doc.length + reference.length + definition.length },
      scrollIntoView: true,
      userEvent: 'input',
    });
  }

  insertTable(): void {
    const cursor = this.getCursor('to');
    const text = this.getLine(cursor.line);
    const lead = text.trim() == '' ? '' : '\n\n';
    const table = '|  |  |\n| --- | --- |\n|  |  |\n';
    this.replaceRange(lead + table, { line: cursor.line, ch: text.length }, undefined, 'input');
    this.setCursor({ line: cursor.line + (lead ? 2 : 0), ch: 2 });
  }

  /** Inserts `[[ ]]` (or `![[ ]]`) around the selection and leaves the caret inside, which opens the link suggester. */
  triggerWikilink(embed: boolean): void {
    this.insertBlock(embed ? '![[' : '[[', ']]');
  }

  // --- Tables (the nested cell editor is not implemented) ---------------------------------------

  get inTableCell(): boolean {
    return this.activeCM !== this.cm;
  }

  getTableSelection(): null {
    return null;
  }

  /** Selects the word, then the line, then the paragraph around the selection. */
  expandText(): void {
    const { state } = this.cm;
    const { main } = state.selection;
    const word = main.empty ? state.wordAt(main.head) : null;
    if (word) {
      this.cm.dispatch({ selection: word });
      return;
    }
    const line = state.doc.lineAt(main.from), lastLine = state.doc.lineAt(main.to);
    if (main.from > line.from || main.to < lastLine.to) {
      this.cm.dispatch({ selection: { anchor: line.from, head: lastLine.to } });
      return;
    }
    let first = line.number, last = lastLine.number;
    while (first > 1 && state.doc.line(first - 1).text.trim() != '') first--;
    while (last < state.doc.lines && state.doc.line(last + 1).text.trim() != '') last++;
    this.cm.dispatch({ selection: { anchor: state.doc.line(first).from, head: state.doc.line(last).to } });
  }
}
