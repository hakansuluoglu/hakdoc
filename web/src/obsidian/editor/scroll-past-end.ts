import type { Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';

/** Space the scroller itself keeps around the text: the file margins and, on touch screens, the floating header. */
interface Insets {
  top: number;
  bottom: number;
}

function readInsets(view: EditorView): Insets {
  const style = view.scrollDOM.ownerDocument.defaultView?.getComputedStyle(view.scrollDOM);
  const px = (value: string | undefined): number => {
    const n = Number.parseFloat(value ?? '');
    return Number.isFinite(n) ? n : 0;
  };
  return { top: px(style?.paddingTop), bottom: px(style?.paddingBottom) };
}

/** Height of the scroller as the editor last measured it; no layout is forced to get it. */
function editorHeight(view: EditorView): number {
  const measured = (view as unknown as { viewState?: { editorHeight?: number } }).viewState?.editorHeight;
  return typeof measured === 'number' ? measured : view.scrollDOM.clientHeight;
}

/**
 * Bottom space that lets the last line be scrolled up to where the text of a note begins, and no
 * further. CodeMirror's own `scrollPastEnd` assumes a scroller without padding and nothing floating
 * over it: with the file margins the last line left the pane entirely, and on a phone it went under
 * the floating header, so a note scrolled to its end showed an empty screen.
 */
const plugin = ViewPlugin.fromClass(
  class {
    height = 1000;
    attrs = { style: 'padding-bottom: 1000px' };
    private insets: Insets | null = null;
    private measuredFor = -1;

    update(update: ViewUpdate): void {
      const { view } = update;
      const outer = editorHeight(view);
      // The insets come from style sheets: read again when the pane's size changed, or when the
      // geometry moved without an edit (a theme, a snippet, the profile).
      if (!this.insets || outer !== this.measuredFor || (update.geometryChanged && !update.docChanged)) {
        this.insets = readInsets(view);
        this.measuredFor = outer;
      }
      const wanted = Math.floor(outer - view.defaultLineHeight - view.documentPadding.top - this.insets.top - this.insets.bottom);
      // A pane shorter than its own insets plus a line (a phone on its side with the keyboard up)
      // gets no extra space; keeping the last value there would leave the space of a taller pane.
      // An editor that has not been measured yet (height 0) keeps the starting value.
      const height = outer > 0 ? Math.max(0, wanted) : wanted;
      if (height >= 0 && height !== this.height) {
        this.height = height;
        this.attrs = { style: `padding-bottom: ${height}px` };
      }
    }
  },
);

export function scrollPastEndOfNote(): Extension {
  return [plugin, EditorView.contentAttributes.of((view) => view.plugin(plugin)?.attrs ?? null)];
}
