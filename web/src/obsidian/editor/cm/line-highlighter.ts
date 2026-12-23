// Turns the class-named nodes of the stream language into DOM classes (design/compat/editor.md §5.2):
// a line node becomes a line decoration carrying its classes verbatim, a token node a mark whose
// classes are the token names prefixed with `cm-`.
import { syntaxTree } from '@codemirror/language';
import { Facet, Prec, RangeSetBuilder, type Extension } from '@codemirror/state';
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import { lineClassNodeProp, tokenClassNodeProp } from './stream-language';

/** Each value is a space-separated list of token names whose spans get `spellcheck="false"`. */
export const ignoreSpellcheckToken = Facet.define<string, ReadonlySet<string>>({
  combine(values) {
    const set = new Set<string>();
    for (const value of values) for (const name of value.split(' ')) if (name) set.add(name);
    return set;
  },
});

const lineDecos = new Map<string, Decoration>();
const markDecos = new Map<string, Decoration>();
const quietMarkDecos = new Map<string, Decoration>();

function lineDeco(classes: string): Decoration {
  let deco = lineDecos.get(classes);
  if (!deco) lineDecos.set(classes, (deco = Decoration.line({ attributes: { class: classes } })));
  return deco;
}

function markDeco(classes: string, ignore: ReadonlySet<string>): Decoration {
  let deco = markDecos.get(classes) ?? quietMarkDecos.get(classes);
  if (deco) return deco;
  const names = classes.split(' ');
  const seen = new Set<string>();
  let className = '', quiet = false;
  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);
    className += (className ? ' cm-' : 'cm-') + name;
    if (ignore.has(name)) quiet = true;
  }
  if (quiet) {
    quietMarkDecos.set(classes, (deco = Decoration.mark({ class: className, attributes: { spellcheck: 'false' } })));
  } else {
    markDecos.set(classes, (deco = Decoration.mark({ class: className })));
  }
  return deco;
}

class LineHighlighter {
  decorations: DecorationSet;
  tree: unknown;
  ignore: ReadonlySet<string>;

  constructor(view: EditorView) {
    this.tree = syntaxTree(view.state);
    this.ignore = view.state.facet(ignoreSpellcheckToken);
    this.decorations = this.build(view);
  }

  update(update: ViewUpdate): void {
    const tree = syntaxTree(update.state);
    const ignore = update.state.facet(ignoreSpellcheckToken);
    if (ignore != this.ignore) {
      // The spellcheck set is baked into the cached marks.
      quietMarkDecos.clear();
      markDecos.clear();
      this.ignore = ignore;
    } else if (tree == this.tree && !update.viewportChanged && !update.docChanged) {
      return;
    }
    this.tree = tree;
    this.decorations = this.build(update.view);
  }

  build(view: EditorView): DecorationSet {
    const builder = new RangeSetBuilder<Decoration>();
    const tree = syntaxTree(view.state);
    const ignore = this.ignore;
    const doc = view.state.doc;
    for (const { from, to } of view.visibleRanges) {
      let lastLine = -1;
      tree.iterate({
        from,
        to,
        enter(node) {
          const type = node.type;
          const lineClasses = type.prop(lineClassNodeProp);
          if (lineClasses) {
            // A line node reaches back to the line start, which can precede the visible range.
            const start = doc.lineAt(node.from).from;
            if (start >= from && start > lastLine) {
              builder.add(start, start, lineDeco(lineClasses));
              lastLine = start;
            }
            return;
          }
          const tokenClasses = type.prop(tokenClassNodeProp);
          if (tokenClasses && node.to > node.from) {
            const start = Math.max(node.from, from), end = Math.min(node.to, to);
            if (end > start) builder.add(start, end, markDeco(tokenClasses, ignore));
            return false;
          }
          return;
        },
      });
    }
    return builder.finish();
  }
}

/** Lowest-precedence view plugin that turns `tokenClassNodeProp` / `lineClassNodeProp` into decorations. */
export const lineHighlighter: Extension = Prec.lowest(
  ViewPlugin.fromClass(LineHighlighter, { decorations: (plugin) => plugin.decorations }),
);
