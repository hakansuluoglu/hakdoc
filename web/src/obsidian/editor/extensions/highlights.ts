// Host highlights: mark decorations with an arbitrary class, added and removed through
// `editor.addHighlights` / `removeHighlights` (design/compat/editor.md §2.7). The search highlight
// class is `obsidian-search-match-highlight`, the "flash a range" class `is-flashing`.
import { Prec, StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';

export const addHighlightEffect = StateEffect.define<{ from: number; to: number; cssClass: string }>({
  map: (value, mapping) => ({ from: mapping.mapPos(value.from), to: mapping.mapPos(value.to), cssClass: value.cssClass }),
});

/** Removes the highlights of one class, or all of them with `null`. */
export const removeHighlightEffect = StateEffect.define<string | null>();

const marks = new Map<string, Decoration>();
function mark(cssClass: string): Decoration {
  let deco = marks.get(cssClass);
  if (!deco) marks.set(cssClass, (deco = Decoration.mark({ class: cssClass })));
  return deco;
}

export const highlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(removeHighlightEffect)) {
        const cssClass = effect.value;
        value = cssClass == null ? Decoration.none : value.update({ filter: (_from, _to, deco) => deco.spec.class != cssClass });
      } else if (effect.is(addHighlightEffect)) {
        const { from, to, cssClass } = effect.value;
        if (to > from) value = value.update({ add: [mark(cssClass).range(from, to)], sort: true });
      }
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** The highlight field at lowest precedence, so every other decoration nests inside the marks. */
export const highlights: Extension = Prec.lowest(highlightField);
