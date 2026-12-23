// The base extension group every Markdown editor state ends with: a shared constant
// (design/compat/editor.md §4.2 "base", §9.2 group 4).
import {
  cursorLineBoundaryBackward,
  cursorLineBoundaryForward,
  defaultKeymap,
  history,
  historyKeymap,
  redo,
  selectLineBoundaryBackward,
  selectLineBoundaryForward,
} from '@codemirror/commands';
import { indentOnInput, indentService } from '@codemirror/language';
import { EditorSelection, EditorState, type Extension, type Range } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  drawSelection,
  keymap,
  rectangularSelection,
  type Command,
  type DecorationSet,
  type KeyBinding,
  type ViewUpdate,
} from '@codemirror/view';
import { indentLess, indentMore } from '../cm-editor';
import { ignoreSpellcheckToken, lineHighlighter } from '../cm/line-highlighter';
import { highlights } from './highlights';

const SPELLCHECK_IGNORED =
  'url inline-code property footref hmd-footnote math link-has-alias formatting-link hmd-codeblock blockid hmd-frontmatter hashtag';

// --- Active lines: `cm-active` on every line that holds a cursor ---------------------------------

const activeLine = Decoration.line({ class: 'cm-active' });

function activeLines(view: EditorView): DecorationSet {
  const { state } = view;
  const decos: Range<Decoration>[] = [];
  let last = -1;
  for (const range of state.selection.ranges) {
    const line = state.doc.lineAt(range.head);
    if (line.from > last) {
      decos.push(activeLine.range(line.from));
      last = line.from;
    }
  }
  return Decoration.set(decos, true);
}

const activeLinePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = activeLines(view);
    }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.selectionSet) this.decorations = activeLines(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

// --- Per-line text direction ----------------------------------------------------------------------

const RTL_CHAR = /[֐-״؀-ۿ܀-ࢬﭐ-﷿ﹰ-ﻼ]/;
const LTR_CHAR = /[A-Za-zÀ-ɏͰ-ϿЀ-ӿ぀-ヿ一-鿿]/;
const dirDecos: Record<string, Decoration> = {
  ltr: Decoration.line({ attributes: { dir: 'ltr' } }),
  rtl: Decoration.line({ attributes: { dir: 'rtl' } }),
  auto: Decoration.line({ attributes: { dir: 'auto' } }),
};

function lineDirection(text: string): 'ltr' | 'rtl' | null {
  const rtl = text.search(RTL_CHAR);
  if (rtl < 0) return /\S/.test(text) ? 'ltr' : null;
  const ltr = text.search(LTR_CHAR);
  return ltr >= 0 && ltr < rtl ? 'ltr' : 'rtl';
}

function lineDirections(view: EditorView): DecorationSet {
  const { doc } = view.state;
  const decos: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    // A blank line inherits the direction of the line before it; before any text it is `auto`.
    let previous: 'ltr' | 'rtl' | 'auto' = 'auto';
    const first = doc.lineAt(from);
    for (let n = first.number - 1, steps = 0; n >= 1 && steps < 20; n--, steps++) {
      const dir = lineDirection(doc.line(n).text);
      if (dir) {
        previous = dir;
        break;
      }
    }
    for (let pos = first.from; pos <= to; ) {
      const line = doc.lineAt(pos);
      const dir = lineDirection(line.text.length > 512 ? line.text.slice(0, 512) : line.text) ?? previous;
      previous = dir;
      decos.push(dirDecos[dir]!.range(line.from));
      pos = line.to + 1;
    }
  }
  return Decoration.set(decos, true);
}

const lineDirectionPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = lineDirections(view);
    }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged) this.decorations = lineDirections(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

// --- Line-boundary movement that stops after a list marker first -----------------------------------

const MARKER_RE = /^(\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?)?)/;

function lineStart(select: boolean, fallback: Command): Command {
  return (view) => {
    const { state } = view;
    let moved = false;
    const selection = EditorSelection.create(
      state.selection.ranges.map((range) => {
        const line = state.doc.lineAt(range.head);
        const marker = MARKER_RE.exec(line.text)![1]!.length;
        // Only when the whole logical line is one visual line; wrapped lines use the stock movement.
        const target = line.from + marker;
        if (marker > 0 && range.head > target && view.lineBlockAt(range.head).from == line.from && view.moveToLineBoundary(range, false).head <= target) {
          moved = true;
          return select ? EditorSelection.range(range.anchor, target) : EditorSelection.cursor(target);
        }
        return range;
      }),
      state.selection.mainIndex,
    );
    if (!moved) return fallback(view);
    view.dispatch({ selection, scrollIntoView: true, userEvent: 'select' });
    return true;
  };
}

/** Bindings of the stock default keymap that the host leaves out. */
const DROPPED_KEYS = new Set(['Alt-ArrowUp', 'Shift-Alt-ArrowUp', 'Alt-ArrowDown', 'Shift-Alt-ArrowDown', 'Alt-l', 'Alt-v', 'Ctrl-m']);

const baseKeymap: readonly KeyBinding[] = [
  { key: 'Home', run: lineStart(false, cursorLineBoundaryBackward), shift: lineStart(true, selectLineBoundaryBackward), preventDefault: true },
  { key: 'End', run: cursorLineBoundaryForward, shift: selectLineBoundaryForward, preventDefault: true },
  { mac: 'Cmd-ArrowLeft', run: lineStart(false, cursorLineBoundaryBackward), shift: lineStart(true, selectLineBoundaryBackward), preventDefault: true },
  { mac: 'Cmd-ArrowRight', run: cursorLineBoundaryForward, shift: selectLineBoundaryForward, preventDefault: true },
  { key: 'Mod-]', run: indentMore },
  { key: 'Mod-[', run: indentLess },
  ...defaultKeymap.filter((binding) => {
    const keys = [binding.key, binding.mac, binding.win, binding.linux].filter((key): key is string => !!key);
    return !keys.some((key) => DROPPED_KEYS.has(key)) && binding.key != 'Home' && binding.key != 'End' && binding.mac != 'Cmd-ArrowLeft' && binding.mac != 'Cmd-ArrowRight' && binding.key != 'Mod-]' && binding.key != 'Mod-[';
  }),
  ...historyKeymap,
  { key: 'Mod-Shift-z', run: redo, preventDefault: true },
];

// IME: some input methods leave the rendered text and the document out of step when a composition
// ends; an empty transaction shortly afterwards makes every plugin re-read the state.
const compositionEnd = EditorView.domEventHandlers({
  compositionend(_evt, view) {
    setTimeout(() => {
      try {
        if (!view.composing) view.dispatch({});
      } catch {
        // The view was destroyed meanwhile.
      }
    }, 100);
    return false;
  },
});

/** The shared base group, in the observed order. */
export const baseExtensions: Extension = [
  EditorView.exceptionSink.of((error) => console.error(error)),
  drawSelection({ drawRangeCursor: false }),
  EditorState.allowMultipleSelections.of(true),
  rectangularSelection(),
  history(),
  EditorState.phrases.of({ 'folded code': '' }),
  EditorView.lineWrapping,
  lineDirectionPlugin,
  indentOnInput(),
  lineHighlighter,
  highlights,
  activeLinePlugin,
  EditorView.clickAddsSelectionRange.of((evt) => evt.altKey && !evt.shiftKey),
  ignoreSpellcheckToken.of(SPELLCHECK_IGNORED),
  keymap.of(baseKeymap),
  // A new line starts at the column of the current line's leading white space.
  indentService.of((context, pos) => {
    const line = context.lineAt(pos, -1);
    return context.countColumn(line.text, /^\s*/.exec(line.text)![0].length);
  }),
  compositionEnd,
];
