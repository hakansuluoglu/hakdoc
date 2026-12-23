// The editor as plain DOM: skeleton of editor.md §6.1, lines and token spans of §5.4-5.6, layers.
// Only the generated theme classes come from a real CodeMirror view (setup.ts).
import { add, afterLayout, collapseIcon, div, el, icon, make, offsetIn, span, type Attrs, type Part } from './dom';
import { metadataContainer, type Prop } from './markdown';
import { codeMirrorClasses } from './setup';

/** Plain text, a ready node (widget), or `[text, token classes without the cm- prefix]`. */
export type Tok = string | Node | [text: string, classes: string];

/** `span` carrying the token classes of editor.md §5.5, each with the `cm-` prefix the DOM uses. */
export function t(text: string, classes: string, ...children: Part[]): HTMLSpanElement {
  const cls = classes.split(/\s+/).filter(Boolean).map((name) => `cm-${name}`).join(' ');
  return make('span', cls, [...(text === '' ? [] : [text]), ...children]);
}

/** The empty widget that stands in for hidden syntax in Live Preview (editor.md §7.2). */
export const hidden = (): HTMLSpanElement => make('span', '', [], { contenteditable: 'false' });

/** CodeMirror's guard image next to a widget at a line edge. */
export const buffer = (): HTMLImageElement => make('img', 'cm-widgetBuffer', [], { 'aria-hidden': 'true' });

export function foldIndicator(collapsed = false): HTMLDivElement {
  const indicator = make('div', `cm-fold-indicator${collapsed ? ' is-collapsed' : ''}`, [], { contenteditable: 'false' });
  collapseIcon(indicator, 'div', 'collapse-indicator', collapsed);
  return indicator;
}

export const foldPlaceholder = (): HTMLSpanElement => make('span', 'cm-foldPlaceholder', ['…']);

/** Indentation of a nested list line: one `span.cm-indent` per unit inside the list-indent span. */
export function listIndent(levels: number): HTMLSpanElement {
  const indent = make('span', `cm-hmd-list-indent cm-hmd-list-indent-${levels}`);
  for (let i = 0; i < levels; i++) span(indent, 'cm-indent', '\t');
  return indent;
}

export interface LineOptions {
  /** `null` leaves the attribute out (frontmatter lines). */
  dir?: string | null;
  attr?: Attrs;
  active?: boolean;
  /** Node after which the hanging indent is measured (the list or quote marker). */
  hang?: Node;
  /** Source lines this row stands for (block widgets cover several). */
  lines?: number;
}

export interface EditorOptions {
  live: boolean;
  title: string;
  props?: Prop[];
  focused?: boolean;
  lineNumbers?: boolean;
  fill?: (editor: Editor) => void;
}

export class Editor {
  readonly sourceEl: HTMLElement;
  readonly editorEl: HTMLElement;
  readonly scroller: HTMLElement;
  readonly sizer: HTMLElement;
  readonly content: HTMLElement;
  readonly backlinks: HTMLElement;
  readonly cursorLayer: HTMLElement;
  readonly selectionLayer: HTMLElement;
  private readonly gutter: HTMLElement | null = null;
  private lineNumber = 1;

  constructor(viewContent: HTMLElement, readonly options: EditorOptions) {
    const rtl = document.body.hasClass('mod-rtl');
    const state = `${options.live ? ' is-live-preview' : ''} is-readable-line-width is-folding show-properties${rtl ? ' is-rtl' : ''}`;
    this.sourceEl = div(viewContent, `markdown-source-view cm-s-obsidian mod-cm6 node-insert-event${state}`, undefined, rtl ? { dir: 'rtl' } : undefined);
    this.editorEl = div(this.sourceEl, ['cm-editor', ...codeMirrorClasses, options.focused ? 'cm-focused' : ''].filter(Boolean).join(' '));
    div(this.editorEl, 'cm-announced', undefined, { 'aria-live': 'polite' });
    this.scroller = div(this.editorEl, 'cm-scroller', undefined, { tabindex: -1 });
    this.sizer = div(this.scroller, 'cm-sizer');
    div(this.sizer, 'inline-title', options.title, { contenteditable: 'true', spellcheck: 'false', tabindex: -1, enterkeyhint: 'done' });
    metadataContainer(this.sizer, options.props ?? []);
    const container = div(this.sizer, 'cm-contentContainer');
    if (options.lineNumbers) {
      const gutters = div(container, 'cm-gutters cm-gutters-before', undefined, { 'aria-hidden': 'true' });
      this.gutter = div(gutters, 'cm-gutter cm-lineNumbers');
      // CodeMirror keeps a hidden widest-number element first so the gutter never changes width.
      div(this.gutter, 'cm-gutterElement', '999', { style: 'height: 0px; visibility: hidden; pointer-events: none;' });
    }
    this.content = div(container, 'cm-content cm-lineWrapping', undefined, {
      contenteditable: 'true',
      role: 'textbox',
      'aria-multiline': 'true',
      spellcheck: 'false',
      autocorrect: 'on',
      autocapitalize: 'on',
      writingsuggestions: 'false',
      translate: 'no',
      'data-language': 'hypermd',
      style: 'tab-size: 4; padding-bottom: 120px;',
    });
    this.backlinks = div(this.sizer, 'embedded-backlinks');
    this.cursorLayer = div(this.scroller, 'cm-layer cm-layer-above cm-cursorLayer', undefined, { 'aria-hidden': 'true', style: 'z-index: 150; animation-duration: 1200ms;' });
    this.selectionLayer = div(this.scroller, 'cm-layer cm-selectionLayer', undefined, { 'aria-hidden': 'true', style: 'z-index: -2;' });
    options.fill?.(this);
  }

  private track(row: HTMLElement, options: LineOptions): void {
    const number = this.lineNumber;
    this.lineNumber += options.lines ?? 1;
    if (!this.gutter) return;
    const cell = div(this.gutter, `cm-gutterElement${options.active ? ' cm-active' : ''}`, String(number));
    // CodeMirror sizes every gutter element to the measured height of its line.
    afterLayout.push(() => {
      cell.style.height = `${row.getBoundingClientRect().height}px`;
    });
  }

  /** One `div.cm-line`. `cls` is the line class string of editor.md §5.4. */
  line(cls: string, toks: Tok[], options: LineOptions = {}): HTMLDivElement {
    const dir = options.dir === undefined ? 'ltr' : options.dir;
    const row = div(this.content, `cm-line${cls === '' ? '' : ` ${cls}`}${options.active ? ' cm-active' : ''}`, undefined, { ...(dir === null ? {} : { dir }), ...options.attr });
    for (const tok of toks) add(row, Array.isArray(tok) ? t(tok[0], tok[1]) : tok);
    if (toks.length === 0) el(row, 'br');
    this.track(row, options);
    const marker = options.hang;
    if (marker) {
      // The app measures the marker and writes a hanging indent on the line (editor.md §6.3).
      afterLayout.push(() => {
        const range = document.createRange();
        range.setStart(row, 0);
        range.setEndAfter(marker);
        const width = Math.round(range.getBoundingClientRect().width);
        row.style.textIndent = `-${width}px`;
        row.style.paddingInlineStart = `${width}px`;
      });
    }
    return row;
  }

  blank(dir = 'ltr'): HTMLDivElement {
    return this.line('', [], { dir });
  }

  /** A block widget: a direct child of `.cm-content` in place of its source lines (editor.md §7.3). */
  block<T extends HTMLElement>(widget: T, lines = 1): T {
    this.content.appendChild(widget);
    this.track(widget, { lines });
    return widget;
  }

  /** Primary cursor after `node`, drawn the way `drawSelection` does: an absolutely placed box. */
  cursorAfter(node: Node): void {
    const cursor = div(this.cursorLayer, 'cm-cursor cm-cursor-primary');
    afterLayout.push(() => {
      const range = document.createRange();
      range.selectNodeContents(node);
      range.collapse(false);
      const box = offsetIn(range, this.scroller);
      cursor.setCssStyles({ left: `${box.left}px`, top: `${box.top}px`, height: `${box.height}px` });
    });
  }

  /** Selection rectangles over the contents of `from` through `to`. */
  select(from: Node, to: Node = from): void {
    afterLayout.push(() => {
      const range = document.createRange();
      range.setStartBefore(from);
      range.setEndAfter(to);
      const origin = this.scroller.getBoundingClientRect();
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width === 0) continue;
        div(this.selectionLayer, 'cm-selectionBackground', undefined, {
          style: `left: ${rect.left - origin.left + this.scroller.scrollLeft}px; top: ${rect.top - origin.top + this.scroller.scrollTop}px; width: ${rect.width}px; height: ${rect.height}px;`,
        });
      }
    });
  }
}

/** `div.embed-actions > div.embed-action.edit-block-button`, the same on every block widget. */
export function embedActions(parent: Node): HTMLDivElement {
  const actions = div(parent, 'embed-actions');
  icon(div(actions, 'embed-action edit-block-button', undefined, { 'aria-label': 'Edit this block' }), 'lucide-code-2');
  return actions;
}
