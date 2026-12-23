// Folding (design/compat/editor.md §4.5): the standard fold state of @codemirror/language, three
// fold services (heading, indent, frontmatter) and inline fold indicators instead of a gutter.
import { codeFolding, foldEffect, foldService, foldable, foldedRanges, syntaxTree, unfoldEffect } from '@codemirror/language';
import { type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { getIcon } from '../../icons/icons';
import { lineClassNodeProp, tokenClassNodeProp } from '../cm/stream-language';

const ATX_RE = /^ {0,3}(#{1,6})(?:\s|$)/;
const SETEXT_RE = /^ {0,3}(=+|-{2,})\s*$/;

function indentColumn(text: string, tabSize: number): number {
  let col = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch == 32) col++;
    else if (ch == 9) col += tabSize - (col % tabSize);
    else return col;
  }
  return -1; // blank
}

/** Line classes of the line starting at `pos`, from the syntax tree. */
function lineClassesAt(state: EditorState, pos: number): string {
  let node = syntaxTree(state).resolveInner(pos, 1);
  for (;;) {
    const classes = node.type.prop(lineClassNodeProp);
    if (classes) return classes;
    if (!node.parent) return '';
    node = node.parent;
  }
}

/** Heading level of a line (1-6), 0 when it is not a heading. Verified against the syntax tree where it is parsed. */
function headingLevel(state: EditorState, lineNo: number): number {
  const { doc } = state;
  const line = doc.line(lineNo);
  const tree = syntaxTree(state);
  const parsed = tree.length >= line.to;
  const atx = ATX_RE.exec(line.text);
  if (atx) {
    if (!parsed) return atx[1]!.length;
    const token = tree.resolveInner(line.from + line.text.indexOf('#'), 1).type.prop(tokenClassNodeProp);
    return token && token.split(' ').includes('header') ? atx[1]!.length : 0;
  }
  if (lineNo < doc.lines && line.text.trim() != '') {
    const next = doc.line(lineNo + 1);
    const setext = SETEXT_RE.exec(next.text);
    if (setext) {
      if (parsed && tree.length >= next.to) {
        const m = /HyperMD-header-line-(\d)/.exec(lineClassesAt(state, next.from));
        return m ? Number(m[1]) : 0;
      }
      return setext[1]!.charAt(0) == '=' ? 1 : 2;
    }
  }
  return 0;
}

function headingFold(state: EditorState, lineStart: number, lineEnd: number): { from: number; to: number } | null {
  const { doc } = state;
  const lineNo = doc.lineAt(lineStart).number;
  const level = headingLevel(state, lineNo);
  if (!level) return null;
  let end = doc.lines;
  for (let n = lineNo + 1; n <= doc.lines; n++) {
    const text = doc.line(n).text;
    // Cheap pre-filter before asking the tree.
    if (!ATX_RE.test(text) && !(n < doc.lines && SETEXT_RE.test(doc.line(n + 1).text))) continue;
    // The underline of this very heading is not a new heading.
    if (n == lineNo + 1 && SETEXT_RE.test(text) && !ATX_RE.test(doc.line(lineNo).text)) continue;
    const other = headingLevel(state, n);
    if (other && other <= level) {
      end = n - 1;
      break;
    }
  }
  // Trailing blank lines stay outside the fold.
  while (end > lineNo && doc.line(end).text.trim() == '') end--;
  if (end <= lineNo) return null;
  return { from: lineEnd, to: doc.line(end).to };
}

function indentFold(state: EditorState, lineStart: number, lineEnd: number): { from: number; to: number } | null {
  const { doc, tabSize } = state;
  const line = doc.lineAt(lineStart);
  const col = indentColumn(line.text, tabSize);
  if (col < 0) return null;
  let last = -1;
  for (let n = line.number + 1; n <= doc.lines; n++) {
    const other = indentColumn(doc.line(n).text, tabSize);
    if (other < 0) continue; // blank lines are skipped
    if (other <= col) break;
    last = n;
  }
  if (last < 0) return null;
  return { from: lineEnd, to: doc.line(last).to };
}

function frontmatterFold(state: EditorState, lineStart: number): { from: number; to: number } | null {
  const { doc } = state;
  const line = doc.lineAt(lineStart);
  if (line.text != '---') return null;
  for (let n = 1; n < line.number; n++) if (doc.line(n).text.trim() != '') return null;
  for (let n = line.number + 1; n <= doc.lines; n++) {
    if (doc.line(n).text == '---') return { from: line.from, to: doc.line(n).to };
  }
  return null;
}

class FoldIndicator extends WidgetType {
  constructor(readonly collapsed: boolean) {
    super();
  }
  eq(other: FoldIndicator): boolean {
    return other.collapsed == this.collapsed;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('div');
    el.className = 'cm-fold-indicator' + (this.collapsed ? ' is-collapsed' : '');
    el.contentEditable = 'false';
    const inner = el.appendChild(document.createElement('div'));
    inner.className = 'collapse-indicator collapse-icon' + (this.collapsed ? ' is-collapsed' : '');
    const icon = getIcon('right-triangle');
    if (icon) inner.appendChild(icon);
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

const openIndicator = Decoration.widget({ widget: new FoldIndicator(false), side: -1 });
const closedIndicator = Decoration.widget({ widget: new FoldIndicator(true), side: -1 });

function buildIndicators(view: EditorView): DecorationSet {
  const { state } = view;
  const { doc } = state;
  const folded = foldedRanges(state);
  const decos: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = doc.lineAt(pos);
      pos = line.to + 1;
      if (line.length == 0) continue;
      const range = foldable(state, line.from, line.to);
      let collapsed = false;
      folded.between(line.from, line.to, (foldFrom) => {
        if (foldFrom >= line.from && foldFrom <= line.to) collapsed = true;
      });
      if (!range && !collapsed) continue;
      // After the indentation, so that nested list items show the indicator next to their marker.
      const indent = /^\s*/.exec(line.text)![0].length;
      decos.push((collapsed ? closedIndicator : openIndicator).range(line.from + indent));
    }
  }
  return Decoration.set(decos, true);
}

const foldIndicators = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    tree: unknown;
    constructor(view: EditorView) {
      this.tree = syntaxTree(view.state);
      this.decorations = buildIndicators(view);
    }
    update(update: ViewUpdate): void {
      const tree = syntaxTree(update.state);
      const foldChanged = update.transactions.some((tr) => tr.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect)));
      if (update.docChanged || update.viewportChanged || foldChanged || tree != this.tree) {
        this.tree = tree;
        this.decorations = buildIndicators(update.view);
      }
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    eventHandlers: {
      mousedown(evt: MouseEvent, view: EditorView) {
        const target = evt.target as HTMLElement | null;
        const indicator = target?.closest?.('.cm-fold-indicator');
        if (!indicator || !view.dom.contains(indicator)) return false;
        const pos = view.posAtDOM(indicator);
        const line = view.state.doc.lineAt(pos);
        let folded: { from: number; to: number } | null = null;
        foldedRanges(view.state).between(line.from, line.to, (from, to) => {
          if (from >= line.from && from <= line.to) folded = { from, to };
        });
        if (folded) {
          view.dispatch({ effects: unfoldEffect.of(folded) });
        } else {
          const range = foldable(view.state, line.from, line.to);
          if (range) view.dispatch({ effects: foldEffect.of(range) });
        }
        evt.preventDefault();
        return true;
      },
    },
  },
);

export interface FoldingOptions {
  heading: boolean;
  indent: boolean;
  frontmatter: boolean;
}

/** Fold state, indicators and the services the settings enable. Empty when folding is off entirely. */
export function folding(options: FoldingOptions): Extension {
  if (!options.heading && !options.indent) return [];
  const services: Extension[] = [];
  if (options.heading) services.push(foldService.of(headingFold));
  if (options.indent) services.push(foldService.of(indentFold));
  if (options.frontmatter) services.push(foldService.of((state, lineStart) => frontmatterFold(state, lineStart)));
  return [codeFolding({ placeholderText: '…' }), foldIndicators, services];
}

export { headingFold, indentFold, frontmatterFold };
