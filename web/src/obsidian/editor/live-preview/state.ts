// What every Live Preview decoration source shares (design/compat/editor.md §7.1): whether the
// editor has focus, whether decorations are frozen (mouse button down), and the flag that
// suppresses reveal right after a file was loaded.
import { StateEffect, StateField, type EditorState, type Extension, type Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { livePreviewMouseUp } from '../state-fields';

export interface LivePreviewFlags {
  /** The editor has focus; without it nothing is revealed. */
  focused: boolean;
  /** The primary mouse button is down: decorations are only mapped, not rebuilt. */
  frozen: boolean;
  /** No selection change or user edit happened since the state was created. */
  untouched: boolean;
  /** Incremented whenever something outside the document asks for a rebuild (an embedded file changed, the metadata cache resolved). */
  generation: number;
}

export const setFocused = StateEffect.define<boolean>();
export const setFrozen = StateEffect.define<boolean>();
/** Asks every Live Preview source to rebuild. */
export const refreshLivePreview = StateEffect.define<null>();

export const livePreviewFlags = StateField.define<LivePreviewFlags>({
  create: () => ({ focused: false, frozen: false, untouched: true, generation: 0 }),
  update(value, tr) {
    let { focused, frozen, untouched, generation } = value;
    for (const effect of tr.effects) {
      if (effect.is(setFocused)) focused = effect.value;
      else if (effect.is(setFrozen)) frozen = effect.value;
      else if (effect.is(livePreviewMouseUp)) frozen = false;
      else if (effect.is(refreshLivePreview)) generation++;
    }
    if (untouched && (tr.selection || (tr.docChanged && !tr.isUserEvent('set')))) untouched = false;
    if (focused == value.focused && frozen == value.frozen && untouched == value.untouched && generation == value.generation) return value;
    return { focused, frozen, untouched, generation };
  },
});

/** Whether a construct spanning `[from, to]` is "touched": focus, and a selection range that overlaps or adjoins it. */
export function isTouched(state: EditorState, from: number, to: number): boolean {
  const flags = state.field(livePreviewFlags, false);
  if (!flags || !flags.focused || flags.untouched) return false;
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

/** Whether a transaction is IME composition input. */
export function isComposing(tr: Transaction): boolean {
  return tr.isUserEvent('input.type.compose');
}

const freezeOnMouseDown = ViewPlugin.fromClass(class {}, {
  eventObservers: {
    mousedown(evt: MouseEvent, view: EditorView) {
      if (evt.button !== 0) return;
      // Observers run before the selection is moved, so the freeze is in place when it does.
      view.dispatch({ effects: setFrozen.of(true) });
    },
  },
});

/** Focus tracking, the freeze while the mouse is down, and the shared flags. */
export const livePreviewStateExtensions: Extension = [
  livePreviewFlags,
  EditorView.focusChangeEffect.of((_state, focusing) => setFocused.of(focusing)),
  freezeOnMouseDown,
  // A view that already has focus when Live Preview is switched on.
  ViewPlugin.fromClass(
    class {
      constructor(view: EditorView) {
        if (view.hasFocus) queueMicrotask(() => view.dispatch({ effects: setFocused.of(true) }));
      }
    },
  ),
];
