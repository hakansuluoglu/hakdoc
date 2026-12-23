// Embeds in rendered Markdown: the loader that turns `span.internal-embed` placeholders into
// content, and the creators markdown/ owns (image, audio, video, PDF). The `md` creator is the
// editor's; it is reached through `app.embedRegistry` at run time (design/seams.md, decision 8).
import type * as O from 'obsidian';
import type * as I from '../internal';
import { asInternal } from '../internal';
import { Component } from '../base/component';
import { Keymap } from '../base/keymap';
import { resolveSubpath } from '../base/cache-helpers';
import { parseLinktext } from '../base/links';
import { loadPdfJs } from '../base/loaders';
import { setIcon } from '../icons/icons';
import { t } from './strings';

/** Note embeds nest this deep; the next level is a file card (design/compat/markdown.md §2.3). */
export const MAX_EMBED_DEPTH = 5;

export const IMAGE_EXTENSIONS = ['bmp', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'avif'];
export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'm4a', '3gp', 'flac', 'ogg', 'oga', 'opus'];
export const VIDEO_EXTENSIONS = ['mp4', 'webm', 'ogv', 'mov', 'mkv'];
export const PDF_EXTENSIONS = ['pdf'];

// ---------------------------------------------------------------------------------------------
// Nesting
// ---------------------------------------------------------------------------------------------

/** Where an embed host sits in the chain of note embeds. */
export interface EmbedTrail {
  /** 1 for an embed in a note opened directly. */
  depth: number;
  /** Paths of the notes rendered above the embedded file, outermost first. */
  ancestors: readonly string[];
}

// The embedded note is rendered by whoever owns the `md` creator, through the public
// `MarkdownRenderer.render` or a reading view of its own, neither of which has a parameter for
// nesting. So the trail is remembered for the host element and for the component the creator
// returned, and a render finds it from its target element (walking up) or, when that element is
// not under the host yet, from the component or owner it was given.
const trails = new WeakMap<object, EmbedTrail>();

/**
 * The trail of the nearest embed host at or above `el`; failing that, the trail recorded for one
 * of `owners` (the component passed to `render`, the owner of a reading view). `null` outside any
 * embed.
 */
export function findEmbedTrail(el: Element | null, ...owners: Array<object | null | undefined>): EmbedTrail | null {
  for (let node: Element | null = el; node; node = node.parentElement) {
    const trail = trails.get(node);
    if (trail) return trail;
  }
  for (const owner of owners) {
    const trail = owner ? trails.get(owner) : undefined;
    if (trail) return trail;
  }
  return null;
}

/**
 * Last line of defence against a chain of embeds whose nesting cannot be traced at all (a creator
 * that renders into a detached element with a component of its own): no note is being loaded as an
 * embed more than this many times at once. Far above anything a real note does.
 */
const MAX_CONCURRENT_LOADS_PER_NOTE = 64;
const activeLoads = new WeakMap<object, Map<string, number>>();

function beginNoteLoad(app: object, path: string): (() => void) | null {
  let counts = activeLoads.get(app);
  if (!counts) activeLoads.set(app, (counts = new Map()));
  const current = counts.get(path) ?? 0;
  if (current >= MAX_CONCURRENT_LOADS_PER_NOTE) return null;
  counts.set(path, current + 1);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    const now = (counts.get(path) ?? 1) - 1;
    if (now <= 0) counts.delete(path);
    else counts.set(path, now);
  };
}

// ---------------------------------------------------------------------------------------------
// Loader
// ---------------------------------------------------------------------------------------------

export interface EmbedEnvironment {
  app: O.App;
  /** Embed components become its children. */
  component: O.Component;
  sourcePath: string;
  /** Number of note embeds above the element being rendered. */
  depth: number;
  ancestors: readonly string[];
  /** Reading view (`false`) or `MarkdownRenderer.render` (`true`): passed on as `displayMode`. */
  displayMode: boolean;
  /** Renders a note's text into an element; used by the built-in note embed. */
  render(markdown: string, el: HTMLElement, sourcePath: string, component: O.Component): Promise<void>;
}

function isFile(value: unknown): value is O.TFile {
  return !!value && typeof value === 'object' && typeof (value as O.TFile).extension === 'string' && !('children' in value);
}

function openLink(env: EmbedEnvironment, linktext: string, event?: MouseEvent | KeyboardEvent): void {
  void env.app.workspace.openLinkText(linktext, env.sourcePath, Keymap.isModEvent(event));
}

/** Makes a non-interactive element behave as a button for mouse, touch and keyboard. */
function asButton(el: HTMLElement, label: string, action: (event: MouseEvent | KeyboardEvent) => void): void {
  el.setAttribute('role', 'button');
  el.setAttribute('tabindex', '0');
  el.setAttribute('aria-label', label);
  el.addEventListener('click', (event) => {
    event.preventDefault();
    action(event);
  });
  el.addEventListener('keydown', (event) => {
    if (event.target !== el || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    action(event);
  });
}

function showMissing(span: HTMLElement, linkpath: string, env: EmbedEnvironment, src: string): void {
  const extension = /\.([^./\\]+)$/.exec(linkpath)?.[1]?.toLowerCase();
  const isNote = extension === undefined || extension === 'md';
  span.addClass('file-embed', isNote ? 'mod-empty' : 'mod-empty-attachment');
  const name = linkpath.split('/').pop() ?? linkpath;
  if (isNote) {
    const text = t('embed.missing-note', { name });
    span.setText(text);
    // Opening a link to a note that does not exist creates it.
    asButton(span, text, (event) => openLink(env, src, event));
  } else {
    span.setText(t('embed.missing-file', { name }));
  }
}

function showFileCard(span: HTMLElement, file: O.TFile, env: EmbedEnvironment): void {
  if (file.extension.toLowerCase() === 'canvas') {
    // Canvases are not drawn in this release; the card keeps the observed frame of a canvas embed.
    span.addClass('canvas-embed', 'inline-embed');
    const title = span.createDiv({ cls: 'embed-title' });
    setIcon(title.createSpan({ cls: 'file-embed-icon' }), 'lucide-layout-dashboard');
    title.appendText(` ${file.basename}`);
  } else {
    span.addClass('file-embed', 'mod-generic');
    const title = span.createDiv({ cls: 'file-embed-title' });
    setIcon(title.createSpan({ cls: 'file-embed-icon' }), 'lucide-file');
    title.appendText(` ${file.name}`);
  }
  asButton(span, file.name, (event) => openLink(env, file.path, event));
}

/**
 * Loads one embed placeholder. Returns what the caller should wait for (the embed component's
 * `load()` result), or nothing for an embed that is complete at once.
 */
function loadEmbed(span: HTMLElement, env: EmbedEnvironment): Promise<unknown> | void {
  const src = span.getAttribute('src') ?? '';
  const { path, subpath } = parseLinktext(src);
  span.empty();
  span.addClass('is-loaded');

  const file: unknown = env.app.metadataCache.getFirstLinkpathDest(path, env.sourcePath);
  if (!isFile(file)) {
    showMissing(span, path, env, src);
    return;
  }

  const isNote = file.extension.toLowerCase() === 'md';
  const embedsItself = !subpath && (env.ancestors.includes(file.path) || file.path === env.sourcePath);
  if (isNote && (env.depth >= MAX_EMBED_DEPTH || embedsItself)) {
    // Too deep, or a whole note that (indirectly) embeds itself: a card instead of another copy.
    // Deliberately stricter than the reference, which repeats a self-embedding note down to the
    // depth limit; a note embedding itself twice would otherwise render 2^5 copies. Embeds of a
    // heading or block of an ancestor are legitimate and are bounded by the depth limit alone.
    showFileCard(span, file, env);
    return;
  }

  const registry = asInternal(env.app).embedRegistry;
  const creator: I.EmbedCreator | null = registry?.getEmbedCreator(file) ?? (isNote ? createNoteEmbed(env) : null);
  if (!creator) {
    showFileCard(span, file, env);
    return;
  }

  const endLoad = isNote ? beginNoteLoad(env.app, file.path) : () => {};
  if (!endLoad) {
    showFileCard(span, file, env);
    return;
  }
  const trail: EmbedTrail = { depth: env.depth + 1, ancestors: [...env.ancestors, env.sourcePath] };
  trails.set(span, trail);
  let embed: I.EmbedComponent;
  try {
    embed = creator(
      { app: env.app, containerEl: span, displayMode: env.displayMode, sourcePath: env.sourcePath, depth: env.depth + 1 },
      file,
      subpath,
    );
  } catch (error) {
    console.error(error);
    endLoad();
    span.empty();
    showFileCard(span, file, env);
    return;
  }
  trails.set(embed, trail);
  // The host of a note embed in rendered Markdown is always this inline span; whatever the creator
  // builds inside it, themes select on these two classes (markdown.md §4.6).
  if (isNote) span.addClass('markdown-embed', 'inline-embed');
  // Loaded here rather than through `addChild`: the parent may never be loaded (plugins pass a
  // fresh component to `MarkdownRenderer.render`), and the result of `load()` is what to wait for.
  let loading: unknown;
  try {
    loading = embed.load() as unknown;
  } catch (error) {
    console.error(error);
  }
  env.component.addChild(embed);
  if (loading && typeof (loading as Promise<unknown>).then === 'function') {
    return (loading as Promise<unknown>).then(endLoad, (error: unknown) => {
      endLoad();
      console.error(error);
    });
  }
  endLoad();
}

/** Loads every embed placeholder under `root` that is not loaded yet; returns what to wait for. */
export function loadEmbeds(root: HTMLElement, env: EmbedEnvironment): Array<Promise<unknown>> {
  const pending: Array<Promise<unknown>> = [];
  for (const span of Array.from(root.querySelectorAll<HTMLElement>('.internal-embed:not(.is-loaded)'))) {
    // Emptied (and so detached) when an outer placeholder was loaded a moment ago.
    if (!root.contains(span)) continue;
    try {
      const result = loadEmbed(span, env);
      if (result) pending.push(result);
    } catch (error) {
      console.error(error);
    }
  }
  return pending;
}

// ---------------------------------------------------------------------------------------------
// Media creators
// ---------------------------------------------------------------------------------------------

function resourceUrl(app: O.App, file: O.TFile, subpath: string): string {
  const url = app.vault.getResourcePath(file);
  // A media fragment (`#t=10`) travels with the address.
  return subpath && /^#t=/.test(subpath) ? `${url}${subpath}` : url;
}

class ImageEmbed extends Component {
  /** The host element; a reading view unloads the embed once this is no longer in a section. */
  containerEl: HTMLElement;

  constructor(
    private context: I.EmbedContext,
    private file: O.TFile,
  ) {
    super();
    this.containerEl = context.containerEl;
    context.containerEl.addClass('media-embed', 'image-embed');
  }

  onload(): void {
    const host = this.context.containerEl;
    const image = createEl('img');
    // Attribute order of the observed element: alt, width, height, src.
    for (const name of ['alt', 'width', 'height']) {
      const value = host.getAttribute(name);
      if (value !== null) image.setAttribute(name, value);
    }
    image.setAttribute('src', this.context.app.vault.getResourcePath(this.file));
    host.empty();
    host.appendChild(image);
  }
}

class AudioEmbed extends Component {
  containerEl: HTMLElement;

  constructor(
    private context: I.EmbedContext,
    private file: O.TFile,
    private subpath: string,
  ) {
    super();
    this.containerEl = context.containerEl;
    context.containerEl.addClass('media-embed', 'audio-embed');
  }

  onload(): void {
    const host = this.context.containerEl;
    host.empty();
    host.createEl('audio', {
      attr: { controls: '', controlslist: 'nodownload', src: resourceUrl(this.context.app, this.file, this.subpath) },
    });
  }
}

class VideoEmbed extends Component {
  containerEl: HTMLElement;

  constructor(
    private context: I.EmbedContext,
    private file: O.TFile,
    private subpath: string,
  ) {
    super();
    this.containerEl = context.containerEl;
    context.containerEl.addClass('media-embed', 'video-embed');
  }

  onload(): void {
    const host = this.context.containerEl;
    const url = this.context.app.vault.getResourcePath(this.file);
    host.empty();
    host.createEl('video', {
      // `#t=0.001` makes the first frame show as the poster; `playsinline` keeps an iPhone from
      // taking the video full screen the moment it starts.
      attr: { controls: '', preload: 'metadata', playsinline: '', src: `${url}${/^#t=/.test(this.subpath) ? this.subpath : '#t=0.001'}` },
    });
  }
}

const PDF_TOOLBAR_HEIGHT = 38;
const PDF_DEFAULT_MAX_HEIGHT = 600;

/** `#page=3&height=400` → `{ page: 3, height: 400 }`. */
export function parsePdfSubpath(subpath: string): { page: number; height: number | null } {
  const params = new URLSearchParams(subpath.replace(/^#/, ''));
  const page = Number.parseInt(params.get('page') ?? '', 10);
  const height = Number.parseInt(params.get('height') ?? '', 10);
  return { page: Number.isFinite(page) && page > 0 ? page : 1, height: Number.isFinite(height) && height > 0 ? height : null };
}

class PdfEmbed extends Component {
  private toolbarEl: HTMLElement;
  private viewerEl: HTMLElement;
  containerEl: HTMLElement;
  private labelEl: HTMLElement;
  private document: { destroy(): Promise<void> | void; numPages: number; getPage(n: number): Promise<any> } | null = null;
  private observer: IntersectionObserver | null = null;

  constructor(
    private context: I.EmbedContext,
    private file: O.TFile,
    private subpath: string,
  ) {
    super();
    const host = context.containerEl;
    this.containerEl = host;
    host.addClass('pdf-embed');
    host.empty();
    this.toolbarEl = host.createDiv({ cls: 'pdf-toolbar' });
    this.labelEl = this.toolbarEl.createSpan({ cls: 'pdf-page-label' });
    const open = this.toolbarEl.createEl('a', {
      cls: 'pdf-open-link clickable-icon',
      attr: { href: context.app.vault.getResourcePath(file), target: '_blank', rel: 'noopener', 'aria-label': t('embed.pdf.open') },
    });
    setIcon(open, 'lucide-external-link');
    this.viewerEl = host.createDiv({ cls: 'pdf-container' });
    this.viewerEl.setAttribute('tabindex', '0');
    // The viewer scrolls its pages inside a fixed height; these three are what makes it one,
    // whatever the stylesheet adds. Pages are positioned relative to it.
    this.viewerEl.style.overflow = 'auto';
    this.viewerEl.style.position = 'relative';
    const { height } = parsePdfSubpath(subpath);
    if (height !== null) this.setHeight(height);
  }

  private setHeight(height: number): void {
    this.viewerEl.style.height = `${height}px`;
    this.context.containerEl.style.height = `${height + PDF_TOOLBAR_HEIGHT}px`;
  }

  async onload(): Promise<void> {
    const host = this.context.containerEl;
    const { page: startPage, height } = parsePdfSubpath(this.subpath);
    try {
      const pdfjs = await loadPdfJs();
      const loaded = await pdfjs.getDocument({ url: this.context.app.vault.getResourcePath(this.file) }).promise;
      if (!this._loaded) {
        void loaded.destroy();
        return;
      }
      this.document = loaded;
      const first = await loaded.getPage(1);
      const base = first.getViewport({ scale: 1 });
      const ratio = base.height / base.width;
      const width = this.viewerEl.clientWidth || host.clientWidth || 600;
      if (height === null) this.setHeight(Math.min(width * ratio, PDF_DEFAULT_MAX_HEIGHT));

      const pages: HTMLElement[] = [];
      for (let number = 1; number <= loaded.numPages; number++) {
        const pageEl = this.viewerEl.createDiv({ cls: 'pdf-page', attr: { 'data-page-number': String(number) } });
        // Reserves the page's room before it is drawn, so scrolling to a page lands on it.
        pageEl.style.aspectRatio = `${base.width} / ${base.height}`;
        pages.push(pageEl);
      }
      const draw = (pageEl: HTMLElement): void => {
        if (pageEl.dataset.drawn) return;
        pageEl.dataset.drawn = 'true';
        void this.drawPage(pageEl, Number(pageEl.dataset.pageNumber));
      };
      if (typeof IntersectionObserver === 'function') {
        this.observer = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (entry.isIntersecting) draw(entry.target as HTMLElement);
            }
          },
          { root: this.viewerEl, rootMargin: '200px 0px' },
        );
        for (const pageEl of pages) this.observer.observe(pageEl);
      } else {
        for (const pageEl of pages.slice(0, 3)) draw(pageEl);
      }
      // The label names the page at the top of the viewer.
      const updateLabel = (): void => {
        const top = this.viewerEl.scrollTop;
        const current = pages.findIndex((pageEl) => pageEl.offsetTop + pageEl.offsetHeight > top + 1);
        this.setLabel(current === -1 ? loaded.numPages : current + 1, loaded.numPages);
      };
      this.registerDomEvent(this.viewerEl, 'scroll', updateLabel, { passive: true });
      const target = pages[Math.min(startPage, loaded.numPages) - 1];
      if (target && startPage > 1) this.viewerEl.scrollTop = target.offsetTop;
      updateLabel();
    } catch (error) {
      console.error(error);
      this.viewerEl.setText(t('embed.pdf.failed'));
    }
  }

  onunload(): void {
    this.observer?.disconnect();
    this.observer = null;
    void this.document?.destroy();
    this.document = null;
  }

  private setLabel(page: number, count: number): void {
    this.labelEl.setText(t('embed.pdf.page', { page: Math.min(page, count), count }));
  }

  private async drawPage(pageEl: HTMLElement, number: number): Promise<void> {
    const loaded = this.document;
    if (!loaded) return;
    try {
      const page = await loaded.getPage(number);
      const base = page.getViewport({ scale: 1 });
      const cssWidth = pageEl.clientWidth || this.viewerEl.clientWidth || base.width;
      // Sharp on dense screens, but bounded: a page is a bitmap of width × height × 4 bytes.
      const scale = (cssWidth / base.width) * Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale });
      const canvas = pageEl.createEl('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = '100%';
      const context = canvas.getContext('2d');
      if (!context) return;
      await page.render({ canvasContext: context, viewport, canvas }).promise;
    } catch (error) {
      if (this._loaded) console.error(error);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Built-in note embed
// ---------------------------------------------------------------------------------------------

/**
 * Display-only note embed, used when no `md` creator is registered (the editor owns the real one,
 * which adds the inline editor). Produces the `MarkdownRenderer.render` form of an embedded note
 * (design/compat/markdown.md §4.6): title, content, open link.
 */
class NoteEmbed extends Component {
  containerEl: HTMLElement;

  constructor(
    private context: I.EmbedContext,
    private file: O.TFile,
    private subpath: string,
    private env: EmbedEnvironment,
  ) {
    super();
    this.containerEl = context.containerEl;
    context.containerEl.addClass('markdown-embed', 'inline-embed');
  }

  async onload(): Promise<void> {
    const { app } = this.context;
    const host = this.context.containerEl;
    host.empty();
    host.createDiv({ cls: 'embed-title markdown-embed-title', text: this.subpath ? '' : this.file.basename });
    const content = host.createDiv({ cls: 'markdown-embed-content' });
    const view = content.createDiv({ cls: 'markdown-preview-view markdown-rendered show-indentation-guide' });
    if (!this.context.displayMode) {
      const link = host.createDiv({ cls: 'markdown-embed-link' });
      setIcon(link, 'lucide-maximize-2');
      const linktext = `${this.file.path}${this.subpath}`;
      asButton(link, t('embed.open-link'), (event) => openLink(this.env, linktext, event));
    }

    let text = await app.vault.cachedRead(this.file);
    if (this.subpath) {
      const cache = app.metadataCache.getFileCache(this.file);
      const found = cache ? resolveSubpath(cache, this.subpath) : null;
      // A heading or block that does not exist embeds nothing, not the whole note.
      text = found ? text.slice(found.start.offset, found.end ? found.end.offset : undefined) : '';
      if (found && !this.context.displayMode) host.setAttribute('data-type', found.type);
    }
    if (!this._loaded) return;
    await this.env.render(text, view, this.file.path, this);
  }
}

function createNoteEmbed(env: EmbedEnvironment): I.EmbedCreator {
  return (context, file, subpath) => new NoteEmbed(context, file as O.TFile, subpath, env) as unknown as I.EmbedComponent;
}

// ---------------------------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------------------------

/** Registers the media embed creators; extensions already taken (by a test, by a plugin) are left alone. */
export function registerMediaEmbeds(registry: I.EmbedRegistry): void {
  const groups: Array<[string[], I.EmbedCreator]> = [
    [IMAGE_EXTENSIONS, (context, file) => new ImageEmbed(context, file as O.TFile) as unknown as I.EmbedComponent],
    [AUDIO_EXTENSIONS, (context, file, subpath) => new AudioEmbed(context, file as O.TFile, subpath) as unknown as I.EmbedComponent],
    [VIDEO_EXTENSIONS, (context, file, subpath) => new VideoEmbed(context, file as O.TFile, subpath) as unknown as I.EmbedComponent],
    [PDF_EXTENSIONS, (context, file, subpath) => new PdfEmbed(context, file as O.TFile, subpath) as unknown as I.EmbedComponent],
  ];
  for (const [extensions, creator] of groups) {
    for (const extension of extensions) {
      if (!registry.isExtensionRegistered(extension)) registry.registerExtension(extension, creator);
    }
  }
}
