// Small dynamic extensions: line numbers, indent guides, bracket closing, smart lists.
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { EditorState, Facet, RangeSet, type Extension, type Range } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  GutterMarker,
  ViewPlugin,
  gutterLineClass,
  gutters,
  keymap,
  lineNumbers,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { getIndentUnit } from '@codemirror/language';

/** Whether list continuation and list-aware line moves are on (`smartIndentList`). */
export const smartIndentList = Facet.define<boolean, boolean>({ combine: (values) => (values.length ? values[0]! : true) });

// --- Line numbers ---------------------------------------------------------------------------------

const activeGutterMarker = new (class extends GutterMarker {
  elementClass = 'cm-active';
})();

// The gutter element of every line that holds a selection head gets `cm-active`.
const activeGutterLines = gutterLineClass.compute(['selection', 'doc'], (state) => {
  const marks: Range<GutterMarker>[] = [];
  let last = -1;
  for (const range of state.selection.ranges) {
    const line = state.doc.lineAt(range.head).from;
    if (line > last) {
      marks.push(activeGutterMarker.range(line));
      last = line;
    }
  }
  return RangeSet.of(marks);
});

export function lineNumberGutter(): Extension {
  return [gutters({ fixed: false }), activeGutterLines, lineNumbers()];
}

// --- Indent guides: leading indentation wrapped per indent unit ------------------------------------

const indentMark = Decoration.mark({ class: 'cm-indent' });
const indentSpacingMark = Decoration.mark({ class: 'cm-indent-spacing' });

function buildIndentGuides(view: EditorView): DecorationSet {
  const { state } = view;
  const { doc, tabSize } = state;
  const unit = getIndentUnit(state);
  const decos: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = doc.lineAt(pos);
      pos = line.to + 1;
      const text = line.text;
      let col = 0, start = 0, i = 0;
      for (; i < text.length; i++) {
        const ch = text.charCodeAt(i);
        if (ch == 9) col += tabSize - (col % tabSize);
        else if (ch == 32) col++;
        else break;
        if (col >= unit) {
          decos.push(indentMark.range(line.from + start, line.from + i + 1));
          start = i + 1;
          col = 0;
        }
      }
      if (i > start) decos.push(indentSpacingMark.range(line.from + start, line.from + i));
    }
  }
  return Decoration.set(decos, true);
}

export const indentGuides: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildIndentGuides(view);
    }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged || getIndentUnit(update.state) != getIndentUnit(update.startState)) {
        this.decorations = buildIndentGuides(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

// --- Bracket closing -------------------------------------------------------------------------------

// A `*` or `_` typed as a list bullet, a rule or a multiplication sign is followed by a space; the
// closing marker that was paired with it a moment ago would then be left behind.
const unpairOnSpace = EditorView.inputHandler.of((view, from, to, text) => {
  if (text != ' ' || from != to || view.composing) return false;
  const { state } = view;
  const before = state.sliceDoc(from - 1, from), after = state.sliceDoc(from, from + 1);
  if ((before != '*' && before != '_') || after != before) return false;
  // Only directly inside an empty pair: `*|*`, not `**|*` (which closes bold).
  if (state.sliceDoc(from - 2, from - 1) == before || state.sliceDoc(from + 1, from + 2) == before) return false;
  view.dispatch({ changes: { from, to: from + 1, insert: ' ' }, selection: { anchor: from + 1 }, userEvent: 'input.type', scrollIntoView: true });
  return true;
});

/** Close-brackets support for the enabled bracket groups; empty when both settings are off. */
export function bracketClosing(pairBrackets: boolean, pairMarkdown: boolean): Extension {
  const brackets: string[] = [];
  if (pairBrackets) brackets.push('(', '[', '{', "'", '"');
  if (pairMarkdown) brackets.push('*', '_', '`', '```');
  if (!brackets.length) return [];
  const extensions: Extension[] = [
    closeBrackets(),
    keymap.of(closeBracketsKeymap),
    EditorState.languageData.of(() => [{ closeBrackets: { brackets } }]),
  ];
  if (pairMarkdown) extensions.push(unpairOnSpace);
  return extensions;
}
