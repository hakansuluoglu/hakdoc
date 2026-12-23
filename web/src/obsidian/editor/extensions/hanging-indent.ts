// Hanging indent: wrapped list, quote and continuation lines align with the text after the marker
// (design/compat/editor.md §6.3). The marker width is measured with the content font.
import { type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';

const PREFIX_RE = /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[.\][ \t]+)?)?/;

/**
 * The inline style of a hanging line. Besides the two declarations the reference writes, it carries
 * the width as `--hd-hanging-indent`: an inline `padding-inline-start` would otherwise replace any
 * padding the stylesheet gives the line (a code block's inner margin, a quote's bar), and the
 * stylesheet needs the number to add its own to it.
 */
export function hangingIndentStyle(width: number): string {
  return `text-indent: -${width}px; padding-inline-start: ${width}px; --hd-hanging-indent: ${width}px`;
}

class HangingIndent {
  decorations: DecorationSet = Decoration.none;
  private font = '';
  private widths = new Map<string, number>();
  private decos = new Map<number, Decoration>();
  private context: CanvasRenderingContext2D | null = null;
  private usable = true;

  constructor(view: EditorView) {
    this.readFont(view);
    this.decorations = this.build(view);
  }

  update(update: ViewUpdate): void {
    let rebuild = update.docChanged || update.viewportChanged;
    if (update.geometryChanged && this.readFont(update.view)) rebuild = true;
    if (update.startState.tabSize != update.state.tabSize) {
      this.widths.clear();
      rebuild = true;
    }
    if (rebuild) this.decorations = this.build(update.view);
  }

  /** Returns whether the font changed. */
  private readFont(view: EditorView): boolean {
    let font = '';
    try {
      const style = view.dom.ownerDocument.defaultView?.getComputedStyle(view.contentDOM);
      if (style) font = style.font || `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    } catch {
      font = '';
    }
    if (font == this.font) return false;
    this.font = font;
    this.widths.clear();
    this.decos.clear();
    return true;
  }

  private measure(view: EditorView, prefix: string): number {
    const cached = this.widths.get(prefix);
    if (cached != null) return cached;
    let width = 0;
    if (this.usable) {
      try {
        this.context ??= view.dom.ownerDocument.createElement('canvas').getContext('2d');
        const ctx = this.context;
        if (ctx && this.font) {
          ctx.font = this.font;
          const space = ctx.measureText(' ').width;
          const tab = space * view.state.tabSize;
          for (const part of prefix.split(/(\t)/)) width += part == '\t' ? tab : part ? ctx.measureText(part).width : 0;
        } else {
          this.usable = !!ctx;
        }
      } catch {
        this.usable = false;
      }
    }
    if (!width) width = prefix.length * view.defaultCharacterWidth;
    width = Math.round(width * 100) / 100;
    this.widths.set(prefix, width);
    return width;
  }

  private build(view: EditorView): DecorationSet {
    const { doc } = view.state;
    const out: Range<Decoration>[] = [];
    for (const { from, to } of view.visibleRanges) {
      for (let pos = from; pos <= to; ) {
        const line = doc.lineAt(pos);
        pos = line.to + 1;
        if (line.length == 0 || line.length > 2000) continue;
        const prefix = PREFIX_RE.exec(line.text)![0];
        if (!prefix || prefix.length == line.length) continue;
        const width = this.measure(view, prefix);
        if (width <= 0) continue;
        let deco = this.decos.get(width);
        if (!deco) {
          deco = Decoration.line({ attributes: { style: hangingIndentStyle(width) } });
          this.decos.set(width, deco);
        }
        out.push(deco.range(line.from));
      }
    }
    return Decoration.set(out, true);
  }
}

export const hangingIndent: Extension = ViewPlugin.fromClass(HangingIndent, { decorations: (plugin) => plugin.decorations });
