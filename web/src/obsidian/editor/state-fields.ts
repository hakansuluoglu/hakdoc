// The state fields and the view plugin the `obsidian` module exports for editor extensions
// (design/compat/editor.md §4.1). All three fields come from one factory: a default value, the real
// value supplied per editor state with `field.init(() => value)`, and one shared effect that
// replaces the value of the field it names.
import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import type * as O from 'obsidian';

interface FieldValue {
  field: StateField<any>;
  value: unknown;
}

/** Sets the value of one of the host fields: `setHostField.of({ field, value })`. */
export const setHostField = StateEffect.define<FieldValue>();

function hostField<T>(initial: T): StateField<T> {
  const field: StateField<T> = StateField.define<T>({
    create: () => initial,
    update(value, tr) {
      for (const effect of tr.effects) {
        if (effect.is(setHostField) && effect.value.field === field) value = effect.value.value as T;
      }
      return value;
    },
  });
  return field;
}

/** The editor's own `EditorView`. */
export const editorEditorField = hostField<EditorView | null>(null) as unknown as typeof O.editorEditorField;

/** The owner of the editor: the `MarkdownView` for a note tab, another `MarkdownFileInfo` otherwise. */
export const editorInfoField = hostField<O.MarkdownFileInfo | null>(null) as unknown as typeof O.editorInfoField;

/** Deprecated alias; the same object as `editorInfoField`. */
export const editorViewField = editorInfoField as unknown as typeof O.editorViewField;

/** `true` in Live Preview, `false` in Source mode. */
export const editorLivePreviewField = hostField<boolean>(false) as unknown as typeof O.editorLivePreviewField;

/** Dispatched when the primary mouse button is released, so frozen Live Preview decorations rebuild. */
export const livePreviewMouseUp = StateEffect.define<null>();

class LivePreviewState {
  mousedown = false;
  private readonly release: (evt: MouseEvent | Event) => void;
  private readonly doc: Document;

  constructor(private readonly view: EditorView) {
    this.doc = view.dom.ownerDocument;
    this.release = () => {
      if (!this.mousedown) return;
      this.mousedown = false;
      // Outside an update cycle: the release arrives as its own DOM event.
      queueMicrotask(() => {
        try {
          this.view.dispatch({ effects: livePreviewMouseUp.of(null) });
        } catch {
          // The view was destroyed between the event and the microtask.
        }
      });
    };
    // The button can be released anywhere, also outside the window.
    this.doc.addEventListener('mouseup', this.release, true);
    this.doc.addEventListener('dragend', this.release, true);
    this.doc.defaultView?.addEventListener('blur', this.release);
  }

  destroy(): void {
    this.doc.removeEventListener('mouseup', this.release, true);
    this.doc.removeEventListener('dragend', this.release, true);
    this.doc.defaultView?.removeEventListener('blur', this.release);
  }
}

/**
 * `view.plugin(livePreviewState)?.mousedown` is `true` while the primary button is held down in the
 * editor; Live Preview decorations are only mapped, not rebuilt, during that time.
 */
export const livePreviewState = ViewPlugin.fromClass(LivePreviewState, {
  eventObservers: {
    mousedown(this: LivePreviewState, evt: MouseEvent) {
      if (evt.button === 0) this.mousedown = true;
    },
  },
}) as unknown as typeof O.livePreviewState;

/** Effect that sets `editorLivePreviewField`. */
export function setLivePreview(value: boolean): StateEffect<unknown> {
  return setHostField.of({ field: editorLivePreviewField as unknown as StateField<any>, value });
}

/** The three `init` extensions of one editor. */
export function hostFieldInit(view: () => EditorView, info: O.MarkdownFileInfo): Extension[] {
  return [
    (editorEditorField as unknown as StateField<EditorView | null>).init(view),
    (editorInfoField as unknown as StateField<O.MarkdownFileInfo | null>).init(() => info),
  ];
}
