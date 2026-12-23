// The inside of a page preview (design/compat/dom-and-css.md §7.8): the note, or the heading or
// block a link points at, rendered through `MarkdownRenderer`. The same component fills the hover
// popover and the sheet a long press opens.
import type * as O from 'obsidian';
import { Component, Keymap, MarkdownRenderer, TFile, parseLinktext, resolveSubpath, setIcon, setTooltip } from '@obsidian';
import { extractMetadata } from '@shared/markdown/metadata.ts';
import { readLiveText } from '../backlink/kit/active-note';
import { asButton } from '../backlink/kit/tree';
import { STRINGS } from './strings';
import { bodyStart, chunkBySections, type TextSlice } from './target';

export interface PreviewRequest {
  linktext: string;
  sourcePath: string;
}

/** Characters rendered at a time; the rest follows as the reader scrolls towards it. */
const CHUNK_SIZE = 6000;

export class PreviewContent extends Component implements O.HoverParent {
  /** Popover opened from a link inside this preview. */
  hoverPopover: O.HoverPopover | null = null;
  /** `.markdown-embed`. */
  containerEl: HTMLElement;
  /** `.markdown-embed-content`: the scroller. */
  contentEl: HTMLElement;
  /** `.markdown-preview-view.markdown-rendered`. */
  previewEl: HTMLElement;
  /** `.markdown-preview-sizer.markdown-preview-section`. */
  sizerEl: HTMLElement;
  file: O.TFile | null = null;
  /** Resolves when the first part is on screen (or the preview has nothing to show). */
  ready: Promise<void>;
  private settle!: { resolve(): void; reject(error: unknown): void };
  private started = false;
  private text = '';
  private chunks: TextSlice[] = [];
  private nextChunk = 0;
  private rendering = false;
  private moreEl: HTMLElement | null = null;

  constructor(
    private app: O.App,
    parent: HTMLElement,
    private request: PreviewRequest,
    /** Called after a link inside the preview was followed. */
    private onNavigate: () => void,
  ) {
    super();
    this.containerEl = parent.createDiv({ cls: 'markdown-embed' });
    this.contentEl = this.containerEl.createDiv({ cls: 'markdown-embed-content node-insert-event' });
    this.previewEl = this.contentEl.createDiv({
      cls: 'markdown-preview-view markdown-rendered node-insert-event show-indentation-guide allow-fold-headings allow-fold-lists show-properties',
    });
    this.sizerEl = this.previewEl.createDiv({ cls: 'markdown-preview-sizer markdown-preview-section' });
    // The editable twin of the reference; never shown here.
    this.containerEl.createDiv({ cls: 'markdown-embed-content' }).hide();
    const linkEl = this.containerEl.createDiv({ cls: 'markdown-embed-link' });
    asButton(linkEl, STRINGS.open);
    setTooltip(linkEl, STRINGS.open);
    setIcon(linkEl, 'lucide-link');
    linkEl.addEventListener('click', (evt) => this.open(evt));
    this.ready = new Promise<void>((resolve, reject) => (this.settle = { resolve, reject }));
  }

  onload(): void {
    // Nothing is read or rendered before the preview is shown: a hover popover loads its children
    // only once its delay has passed, and one the pointer left before that is never loaded.
    if (!this.started) {
      this.started = true;
      this.fill().then(this.settle.resolve, this.settle.reject);
    }
    this.registerDomEvent(this.sizerEl, 'click', (evt) => this.onClick(evt));
    this.registerDomEvent(this.sizerEl, 'auxclick', (evt) => {
      if (evt.button === 1) this.onClick(evt);
    });
    this.registerDomEvent(this.sizerEl, 'mouseover', (evt) => this.onHover(evt));
    this.registerDomEvent(this.contentEl, 'scroll', () => this.onScroll(), { passive: true });
  }

  /** Opens the previewed note (at the previewed place) in the main area. */
  open(evt: MouseEvent | KeyboardEvent | null): void {
    void this.app.workspace.openLinkText(this.request.linktext, this.request.sourcePath, evt ? Keymap.isModEvent(evt) : false, { active: true });
    this.onNavigate();
  }

  /** What the preview is of, for a title. */
  get title(): string {
    const { path, subpath } = parseLinktext(this.request.linktext);
    const name = this.file ? (this.file.extension === 'md' ? this.file.basename : this.file.name) : path;
    return subpath ? `${name} > ${subpath.replace(/^#\^?/, '').replace(/#\^?/g, ' > ')}` : name;
  }

  private message(text: string): void {
    this.sizerEl.empty();
    this.sizerEl.createDiv({ cls: 'pane-empty page-preview-message', text });
    this.containerEl.addClass('is-loaded');
  }

  private async fill(): Promise<void> {
    const { linktext, sourcePath } = this.request;
    const { path, subpath } = parseLinktext(linktext);
    const { vault, metadataCache } = this.app;
    let file: O.TFile | null;
    if (path === '') {
      const source = vault.getAbstractFileByPath(sourcePath);
      file = source instanceof TFile ? source : null;
    } else {
      file = metadataCache.getFirstLinkpathDest(path, sourcePath);
    }
    this.file = file;
    if (!file) {
      this.message(STRINGS.notCreated(path));
      this.containerEl.addClass('mod-empty');
      return;
    }
    if (file.extension !== 'md') {
      // Images, PDFs, audio and the like: the embed of the file is its preview.
      try {
        await MarkdownRenderer.render(this.app, `![[${file.path}]]`, this.sizerEl, sourcePath, this);
      } catch {
        this.message(STRINGS.cannotPreview);
      }
      this.containerEl.addClass('is-loaded');
      return;
    }
    let text: string;
    try {
      text = await readLiveText(this.app, file);
    } catch {
      this.message(STRINGS.failed);
      return;
    }
    this.text = text;
    // Positions must fit the text that is rendered, so they are read from it and not from the index.
    const meta = extractMetadata(text);
    let from = bodyStart(text);
    let to = text.length;
    const target = subpath ? resolveSubpath(meta, subpath) : null;
    if (target) {
      from = target.start.offset;
      to = target.end ? target.end.offset : text.length;
    } else if (this.showsInlineTitle()) {
      this.sizerEl.createDiv({ cls: 'inline-title', text: file.basename, attr: { dir: 'auto' } });
    }
    this.chunks = chunkBySections(meta.sections ?? [], from, to, CHUNK_SIZE);
    if (this.chunks.length === 0 && !target) this.sizerEl.createDiv({ cls: 'page-preview-message pane-empty', text: '' });
    await this.renderNext();
    this.containerEl.addClass('is-loaded');
  }

  private showsInlineTitle(): boolean {
    const vault = this.app.vault as O.Vault & { getConfig?(key: string): unknown };
    return typeof vault.getConfig !== 'function' || vault.getConfig('showInlineTitle') !== false;
  }

  private async renderNext(): Promise<void> {
    const chunk = this.chunks[this.nextChunk];
    const file = this.file;
    if (!chunk || !file || this.rendering) return;
    this.rendering = true;
    this.nextChunk++;
    this.moreEl?.remove();
    this.moreEl = null;
    try {
      await MarkdownRenderer.render(this.app, this.text.slice(chunk.from, chunk.to), this.sizerEl, file.path, this);
    } catch (error) {
      console.error(error);
    }
    this.rendering = false;
    if (this.nextChunk < this.chunks.length) {
      // Scrolling gets there by itself; the button is for the keyboard and for a first part that does not fill the box.
      const moreEl = this.sizerEl.createDiv({ cls: 'page-preview-more text-icon-button' });
      asButton(moreEl);
      moreEl.createSpan({ cls: 'text-button-label', text: STRINGS.more });
      moreEl.addEventListener('click', () => void this.renderNext());
      this.moreEl = moreEl;
    }
  }

  private onScroll(): void {
    const el = this.contentEl;
    if (el.scrollTop + el.clientHeight * 2 >= el.scrollHeight) void this.renderNext();
  }

  private linkOf(target: EventTarget | null): HTMLAnchorElement | null {
    const link = target instanceof Element ? target.closest('a.internal-link') : null;
    return link instanceof HTMLAnchorElement && this.sizerEl.contains(link) ? link : null;
  }

  private onClick(evt: MouseEvent): void {
    const link = this.linkOf(evt.target);
    if (!link || evt.defaultPrevented || (evt.button !== 0 && evt.button !== 1)) return;
    evt.preventDefault();
    evt.stopPropagation();
    const linktext = link.getAttribute('data-href') ?? link.getAttribute('href') ?? '';
    void this.app.workspace.openLinkText(linktext, this.file?.path ?? this.request.sourcePath, evt.button === 1 ? 'tab' : Keymap.isModEvent(evt), { active: true });
    this.onNavigate();
  }

  private onHover(evt: MouseEvent): void {
    const link = this.linkOf(evt.target);
    if (!link) return;
    if (evt.relatedTarget instanceof Node && link.contains(evt.relatedTarget)) return;
    // Links in a preview behave like links in the reading view; the popover they open hangs on this one.
    this.app.workspace.trigger('hover-link', {
      event: evt,
      source: 'preview',
      hoverParent: this,
      targetEl: link,
      linktext: link.getAttribute('data-href') ?? link.getAttribute('href') ?? '',
      sourcePath: this.file?.path ?? this.request.sourcePath,
    });
  }
}
