// Widgets of Live Preview (design/compat/editor.md §7.2-7.4). Each `eq` compares the source the
// widget was built from, so an unchanged widget keeps its DOM across decoration rebuilds.
import { EditorView, WidgetType } from '@codemirror/view';
import type * as O from 'obsidian';
import { Component } from '../../base/component';
import { sanitizeHTMLToDom } from '../../base/html';
import { finishRenderMath, renderMath } from '../../base/loaders';
import { getIcon, setIcon } from '../../icons/icons';
import { anyPhase } from '../../internal';
import type { EmbedRegistry } from '../../markdown/internal';
import { MarkdownPreviewRenderer, MarkdownRenderer } from '../../markdown/renderer';
import { t } from '../strings';

/** What widgets need from the editor component they live in. */
export interface LivePreviewHost {
  app: O.App;
  owner: unknown;
  cm: EditorView;
  readonly path: string;
  readonly file: O.TFile | null;
}

const NEVER_RENDERED = 'script, style, link, meta, object, embed, webview';
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'webp', 'avif', 'apng', 'ico']);

export function isImagePath(path: string): boolean {
  const clean = path.split(/[?#]/)[0]!;
  const dot = clean.lastIndexOf('.');
  return dot >= 0 && IMAGE_EXTENSIONS.has(clean.slice(dot + 1).toLowerCase());
}

export function isExternalUrl(url: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/|www\.)/i.test(url.trim());
}

/** The handler a plugin registered for a fenced-code language, if any. */
export function codeBlockProcessor(lang: string): unknown {
  if (!lang) return undefined;
  try {
    const registry = (MarkdownPreviewRenderer as unknown as { codeBlockPostProcessors?: Record<string, unknown> }).codeBlockPostProcessors;
    return registry && Object.prototype.hasOwnProperty.call(registry, lang) ? registry[lang] : undefined;
  } catch {
    return undefined;
  }
}

/** Renders Markdown through the reading-view renderer; falls back to the plain source when it is not available. */
export function renderMarkdown(host: LivePreviewHost, markdown: string, el: HTMLElement, component: Component): void {
  try {
    const done = MarkdownRenderer.render(host.app, markdown, el, host.path, component);
    if (done && typeof done.catch == 'function') done.catch((error: unknown) => console.error(error));
  } catch (error) {
    if ((error as Error | undefined)?.name != 'NotImplementedError') console.error(error);
    el.empty();
    el.createEl('pre', { text: markdown });
  }
}

/** `div.embed-actions > div.embed-action.edit-block-button`: places the caret inside the block's source. */
function addEditButton(root: HTMLElement, view: EditorView): void {
  const actions = root.createDiv({ cls: 'embed-actions' });
  const button = actions.createDiv({ cls: 'embed-action edit-block-button', attr: { 'aria-label': t('embed.edit-block'), role: 'button', tabindex: '0' } });
  setIcon(button, 'lucide-code-2');
  const edit = (evt: Event): void => {
    evt.preventDefault();
    evt.stopPropagation();
    const pos = view.posAtDOM(root);
    const line = view.state.doc.lineAt(Math.min(pos, view.state.doc.length));
    view.focus();
    view.dispatch({ selection: { anchor: Math.min(view.state.doc.length, line.from + Math.min(line.length, 1)) }, scrollIntoView: true });
  };
  button.addEventListener('mousedown', (evt) => evt.preventDefault());
  button.addEventListener('click', edit);
  button.addEventListener('keydown', (evt) => {
    if (evt.key == 'Enter' || evt.key == ' ') edit(evt);
  });
}

// --- Small inline widgets -------------------------------------------------------------------------

/** Hidden syntax: an empty, non-editable span. */
export class HiddenWidget extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.contentEditable = 'false';
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

/** A blockquote marker deeper than the first level. */
export class QuoteBorderWidget extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-blockquote-border cm-transparent';
    el.textContent = '>';
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

/** The "opens outside" marker after an external link. */
export class ExternalLinkWidget extends WidgetType {
  constructor(readonly url: string) {
    super();
  }
  eq(other: ExternalLinkWidget): boolean {
    return other.url == this.url;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-formatting cm-formatting-link-string cm-string cm-url external-link';
    el.contentEditable = 'false';
    el.dataset.href = this.url;
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

/** The task checkbox that stands for `- [c]`. */
export class CheckboxWidget extends WidgetType {
  constructor(readonly status: string) {
    super();
  }
  eq(other: CheckboxWidget): boolean {
    return other.status == this.status;
  }
  toDOM(view: EditorView): HTMLElement {
    const label = document.createElement('label');
    label.className = 'task-list-label';
    label.contentEditable = 'false';
    const input = label.appendChild(document.createElement('input'));
    input.type = 'checkbox';
    input.className = 'task-list-item-checkbox';
    input.dataset.task = this.status;
    input.checked = this.status != ' ';
    // Keep the caret where it is; only the status character changes.
    label.addEventListener('mousedown', (evt) => evt.preventDefault());
    input.addEventListener('click', (evt) => {
      // A plugin may take the click over: Tasks listens on the editor element, rewrites the line
      // itself (done date, next recurrence) and calls `preventDefault`. Its listener runs after
      // this one, so the host decides at the very end of the event's way up, on the window. The
      // timer covers a listener in between that stops the propagation.
      const win = input.ownerDocument.defaultView ?? window;
      let settled = false;
      const settle = (): void => {
        if (settled) return;
        settled = true;
        win.removeEventListener('click', atEnd);
        if (evt.defaultPrevented || !label.isConnected) return;
        const pos = view.posAtDOM(label);
        const line = view.state.doc.lineAt(pos);
        const m = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)(.)\]/.exec(line.text);
        if (!m) {
          // Not a task line after all: the box keeps showing what the text says.
          input.checked = this.status != ' ';
          return;
        }
        const at = line.from + m[1]!.length;
        view.dispatch({ changes: { from: at, to: at + 1, insert: m[2] == ' ' ? 'x' : ' ' }, userEvent: 'input.task' });
      };
      const atEnd = (reached: Event): void => {
        if (reached === evt) settle();
      };
      win.addEventListener('click', atEnd);
      win.setTimeout(settle, 0);
    });
    return label;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

/** The language label (and copy button) on the opening line of a code block. */
export class FlairWidget extends WidgetType {
  constructor(readonly language: string) {
    super();
  }
  eq(other: FlairWidget): boolean {
    return other.language == this.language;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('span');
    el.className = 'code-block-flair';
    el.setAttribute('aria-label', t('code.copy'));
    el.setAttribute('role', 'button');
    el.contentEditable = 'false';
    if (this.language) el.textContent = this.language;
    else setIcon(el, 'lucide-copy');
    el.addEventListener('mousedown', (evt) => evt.preventDefault());
    el.addEventListener('click', (evt) => {
      evt.preventDefault();
      const { doc } = view.state;
      const first = doc.lineAt(view.posAtDOM(el));
      const fence = /^\s*(`{3,}|~{3,})/.exec(first.text)?.[1];
      if (!fence) return;
      const lines: string[] = [];
      for (let n = first.number + 1; n <= doc.lines; n++) {
        const text = doc.line(n).text;
        if (new RegExp(`^\\s*${fence[0] == '`' ? '`' : '~'}{${fence.length},}\\s*$`).test(text)) break;
        lines.push(text);
      }
      void navigator.clipboard?.writeText(lines.join('\n')).catch(() => {});
    });
    return el;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

/** The rule that stands for a thematic break. */
export class HrWidget extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    return document.createElement('hr');
  }
  ignoreEvent(): boolean {
    return false;
  }
}

// --- Math --------------------------------------------------------------------------------------------

export class MathWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly block: boolean,
  ) {
    super();
  }
  eq(other: MathWidget): boolean {
    return other.source == this.source && other.block == this.block;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.block ? 'div' : 'span');
    el.className = this.block ? 'math math-block cm-embed-block' : 'math';
    el.contentEditable = 'false';
    try {
      el.appendChild(renderMath(this.source, this.block));
      void finishRenderMath().then(
        () => view.requestMeasure(),
        () => {},
      );
    } catch (error) {
      console.error(error);
      el.textContent = this.source;
    }
    if (this.block) addEditButton(el, view);
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

// --- HTML ----------------------------------------------------------------------------------------------

export class HtmlWidget extends WidgetType {
  constructor(
    readonly html: string,
    readonly block: boolean,
  ) {
    super();
  }
  eq(other: HtmlWidget): boolean {
    return other.html == this.html && other.block == this.block;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.block ? 'div' : 'span');
    el.className = this.block ? 'cm-html-embed cm-embed-block' : 'cm-html-embed';
    el.tabIndex = -1;
    el.contentEditable = 'false';
    try {
      const fragment = sanitizeHTMLToDom(this.html);
      fragment.querySelectorAll(NEVER_RENDERED).forEach((node) => node.remove());
      el.appendChild(fragment);
    } catch (error) {
      console.error(error);
      el.textContent = this.html;
    }
    if (this.block) addEditButton(el, view);
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

// --- Rendered blocks: callouts, tables, code blocks with a processor ----------------------------------------

export type RenderedBlockKind = 'callout' | 'table' | 'code';

export class RenderedBlockWidget extends WidgetType {
  private component: Component | null = null;

  constructor(
    readonly host: LivePreviewHost,
    readonly kind: RenderedBlockKind,
    readonly source: string,
    readonly language: string = '',
  ) {
    super();
  }

  eq(other: RenderedBlockWidget): boolean {
    return other.kind == this.kind && other.source == this.source && other.language == this.language && other.host === this.host;
  }

  toDOM(view: EditorView): HTMLElement {
    const root = document.createElement('div');
    root.contentEditable = 'false';
    const component = (this.component = new Component());
    component.load();
    let target = root;
    if (this.kind == 'callout') {
      root.className = 'cm-embed-block cm-callout';
      root.tabIndex = -1;
      target = root.createDiv({ cls: 'markdown-rendered show-indentation-guide' });
    } else if (this.kind == 'table') {
      root.className = 'cm-embed-block cm-table-widget markdown-rendered';
      root.setAttribute('dir', 'auto');
      target = root.createDiv({ cls: 'table-wrapper' });
    } else {
      root.className = `cm-preview-code-block cm-embed-block markdown-rendered cm-lang-${this.language}`;
      root.tabIndex = -1;
    }
    renderMarkdown(this.host, this.source, target, component);
    if (this.kind == 'table') target.querySelector('table')?.classList.add('table-editor');
    addEditButton(root, view);
    // Rendered content settles asynchronously (images, embeds, processors); heights must be re-read.
    if (typeof ResizeObserver != 'undefined') {
      const observer = new ResizeObserver(() => view.requestMeasure());
      observer.observe(root);
      component.register(() => observer.disconnect());
    }
    return root;
  }

  destroy(): void {
    this.component?.unload();
    this.component = null;
  }

  ignoreEvent(evt: Event): boolean {
    // Clicks on interactive content (links, checkboxes, buttons) belong to the widget.
    return evt.type != 'mousedown' || !!(evt.target as HTMLElement | null)?.closest?.('a, button, input, summary, .callout-fold, .edit-block-button, .clickable-icon');
  }
}

// --- Images and embeds --------------------------------------------------------------------------------------

export interface ImageSpec {
  /** Vault link text or external URL as written. */
  src: string;
  alt: string;
  width?: string;
  height?: string;
}

/** Splits `alt|100` / `alt|50x60` into the alt text and the size. */
export function parseImageSize(alt: string): { alt: string; width?: string; height?: string } {
  const m = /^(.*?)\|?(\d+)(?:x(\d+))?$/.exec(alt);
  if (!m || (m[1] && !alt.includes('|'))) return { alt };
  return { alt: m[1] ?? '', width: m[2], height: m[3] };
}

function resourcePath(app: O.App, file: O.TFile): string {
  try {
    return (app.vault as unknown as { getResourcePath?(file: O.TFile): string }).getResourcePath?.(file) ?? '';
  } catch (error) {
    console.error(error);
    return '';
  }
}

export class ImageWidget extends WidgetType {
  constructor(
    readonly host: LivePreviewHost,
    readonly spec: ImageSpec,
    readonly internal: boolean,
  ) {
    super();
  }
  eq(other: ImageWidget): boolean {
    return (
      other.internal == this.internal &&
      other.spec.src == this.spec.src &&
      other.spec.alt == this.spec.alt &&
      other.spec.width == this.spec.width &&
      other.spec.height == this.spec.height &&
      other.host === this.host
    );
  }
  toDOM(view: EditorView): HTMLElement {
    const { spec } = this;
    const el = document.createElement('div');
    el.contentEditable = 'false';
    el.className = this.internal ? 'internal-embed media-embed image-embed is-loaded' : 'image-embed';
    el.setAttribute('src', spec.src);
    el.setAttribute('alt', spec.alt);
    if (spec.width) el.setAttribute('width', spec.width);
    if (spec.height) el.setAttribute('height', spec.height);
    const wrapper = el.createDiv({ cls: 'image-wrapper' });
    const img = wrapper.createEl('img');
    img.alt = spec.alt;
    if (spec.width) img.width = Number(spec.width);
    if (spec.height) img.height = Number(spec.height);
    img.draggable = false;
    img.addEventListener('load', () => view.requestMeasure());
    img.addEventListener('error', () => view.requestMeasure());
    let url = spec.src;
    if (this.internal) {
      const app = this.host.app;
      const file = app.metadataCache?.getFirstLinkpathDest?.(spec.src.split('#')[0]!, this.host.path) ?? null;
      url = file ? resourcePath(app, file) : '';
      if (!file) el.classList.add('is-unresolved');
    } else if (!/^(?:https?:|data:|blob:|\/\/)/i.test(url)) {
      // A relative path in ![alt](path) is a vault path.
      const app = this.host.app;
      let path = url;
      try {
        path = decodeURIComponent(url);
      } catch {
        // Keep the text as written.
      }
      const file = app.metadataCache?.getFirstLinkpathDest?.(path, this.host.path) ?? null;
      url = file ? resourcePath(app, file) || url : url;
    }
    if (url) img.src = url;
    wrapper.createDiv({ cls: 'image-resize-corner' });
    el.createDiv({ cls: 'embed-actions' });
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

/** A note, heading, block or media embed created through the embed registry. */
export class EmbedWidget extends WidgetType {
  private component: (O.Component & { unload(): void }) | null = null;

  constructor(
    readonly host: LivePreviewHost,
    readonly linktext: string,
    readonly alias: string,
    readonly generation: number,
  ) {
    super();
  }

  eq(other: EmbedWidget): boolean {
    return other.linktext == this.linktext && other.alias == this.alias && other.generation == this.generation && other.host === this.host;
  }

  toDOM(view: EditorView): HTMLElement {
    const { host, linktext } = this;
    const app = host.app;
    const el = document.createElement('div');
    el.contentEditable = 'false';
    el.tabIndex = -1;
    el.setAttribute('src', linktext);
    el.setAttribute('alt', this.alias || linktext);
    const hash = linktext.indexOf('#');
    const path = hash < 0 ? linktext : linktext.slice(0, hash);
    const subpath = hash < 0 ? '' : linktext.slice(hash);
    const file = path ? (app.metadataCache?.getFirstLinkpathDest?.(path, host.path) ?? null) : host.file;
    el.className = 'internal-embed';
    if (!file) {
      // Not created yet: shown like an unresolved link.
      el.addClass('file-embed', 'mod-empty', 'is-unresolved');
      el.textContent = t('link.missing', { name: path });
      return el;
    }
    const registry = (app as unknown as { embedRegistry?: EmbedRegistry }).embedRegistry;
    let creator: ReturnType<EmbedRegistry['getEmbedCreator']> = null;
    try {
      creator = registry?.getEmbedCreator?.(file) ?? null;
    } catch (error) {
      console.error(error);
    }
    if (!creator) {
      el.addClass('file-embed', 'mod-generic', 'is-loaded');
      const title = el.createDiv({ cls: 'file-embed-title' });
      const icon = getIcon('lucide-file');
      if (icon) title.createSpan({ cls: 'file-embed-icon' }).appendChild(icon);
      title.appendText(` ${file.name}`);
      return el;
    }
    if (subpath.startsWith('#^')) el.dataset.type = 'block';
    else if (subpath) el.dataset.type = 'heading';
    try {
      const depth = ((host.owner as { depth?: number } | null)?.depth ?? 0) + 1;
      const component = creator({ app, containerEl: el, sourcePath: host.path, depth, state: {} }, file, subpath);
      this.component = component as unknown as O.Component & { unload(): void };
      const loaded = component.load() as unknown;
      if (loaded && typeof (loaded as Promise<unknown>).then == 'function') {
        (loaded as Promise<unknown>).then(
          () => view.requestMeasure(),
          (error) => console.error(error),
        );
      }
    } catch (error) {
      console.error(error);
      el.textContent = linktext;
    }
    if (typeof ResizeObserver != 'undefined') {
      const observer = new ResizeObserver(() => view.requestMeasure());
      observer.observe(el);
      const component = this.component as unknown as { register?(cb: () => void): void } | null;
      if (component?.register) component.register(() => observer.disconnect());
    }
    return el;
  }

  destroy(): void {
    try {
      this.component?.unload();
    } catch (error) {
      console.error(error);
    }
    this.component = null;
  }

  ignoreEvent(evt: Event): boolean {
    return evt.type != 'mousedown' || !!(evt.target as HTMLElement | null)?.closest?.('a, button, input, .markdown-embed-link, .clickable-icon');
  }
}

/** Opens a link the way the workspace does; external URLs go to a new browser tab. */
export function openLink(host: LivePreviewHost, target: string, external: boolean, newLeaf: unknown): void {
  if (external) {
    let url = target.trim();
    if (/^www\./i.test(url)) url = 'https://' + url;
    else if (/^[^\s:/@]+@[^\s@]+$/.test(url)) url = 'mailto:' + url;
    window.open(url, '_blank', 'noopener');
    return;
  }
  const workspace = anyPhase(host.app.workspace) as unknown as { openLinkText?(linktext: string, sourcePath: string, newLeaf?: unknown): Promise<void> } | undefined;
  void workspace?.openLinkText?.(target, host.path, newLeaf)?.catch?.((error: unknown) => console.error(error));
}
