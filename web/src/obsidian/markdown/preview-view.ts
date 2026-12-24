import type * as O from 'obsidian';
import type * as I from '../internal';
import { asInternal } from '../internal';
import { parseFrontMatterCssClasses } from '@shared/markdown/frontmatter.ts';
import type { Loc } from '@shared/markdown/types.ts';
import { getLinkpath } from '../base/links';
import { debounce } from '../base/util';
import { setIcon } from '../icons/icons';
import { createDocId, setRenderHooks } from './context';
import { findEmbedTrail, loadEmbeds } from './embeds';
import { registerLinkDomEvents } from './link-events';
import { lineBreaksOption, parseNote, runPostProcessors, sanitizeSection, settleAll } from './pipeline';
import { refreshCalloutIcons } from './post-processors';
import { PreviewSearch } from './preview-search';
import { MarkdownRenderer } from './renderer';
import { replaceCodeBlock, toggleTaskOnLine } from './source-edit';
import { t } from './strings';

/** One wrapper in the sizer: a top-level block, or the header / footer (level 0). */
export interface PreviewSection {
  /** Section HTML before sanitising: the identity of the content. Empty for header and footer. */
  html: string;
  type: string;
  /** 0 header/footer, 1-6 headings, 7 everything else. */
  level: number;
  start: Loc;
  end: Loc;
  el: HTMLElement;
  /** Sanitised, decorated and post-processed. */
  rendered: boolean;
  /** Height of the section's slot in the sizer, in pixels; meaningful when `measured`. */
  height: number;
  measured: boolean;
  /** A folded heading: the sections under it are hidden. */
  collapsed: boolean;
  /** Under a folded heading. */
  hidden: boolean;
}

interface Scheduler {
  request(callback: () => void): number;
  cancel(handle: number): void;
}

const READING_CONFIG_CLASSES: Array<[cls: string, key: string, fallback: unknown, on: (value: unknown) => boolean]> = [
  ['is-readable-line-width', 'readableLineLength', true, Boolean],
  ['allow-fold-headings', 'foldHeading', true, Boolean],
  ['allow-fold-lists', 'foldIndent', true, Boolean],
  ['show-indentation-guide', 'showIndentGuide', true, Boolean],
  ['show-properties', 'propertiesInDocument', 'visible', (value) => value !== 'hidden'],
  ['rtl', 'rightToLeft', false, Boolean],
];

/** Sections rendered per frame before the clock is looked at, and the budget after that (markdown.md §3). */
const MIN_SECTIONS_PER_STEP = 10;
const STEP_BUDGET_MS = 5;
/** New sections measured per display pass. */
const MEASURE_BATCH = 100;
/**
 * How far outside the viewport sections stay attached: three viewports, and at least 2000px. A
 * browser scrolls on its own thread and shows what is in the document at that moment; with one
 * viewport of margin a hard fling outran the attaching and the screen came up empty. A note of up
 * to about four screens is attached whole, wherever the reader is in it.
 */
const WINDOW_VIEWPORTS = 3;
const WINDOW_MIN_PX = 2000;
/** Stand-in height of a section that has not been measured yet. */
const ESTIMATED_HEIGHT = 28;
const FLASH_MS = 1500;

/** Whether this environment lays elements out at all (unit-test DOMs do not). */
function hasLayoutEngine(): boolean {
  return typeof document !== 'undefined' && document.documentElement.getClientRects().length > 0;
}

function decorateIndicator(indicator: HTMLElement): void {
  setIcon(indicator, 'right-triangle');
  // The indicator is the fold control: reachable by keyboard and announced.
  indicator.setAttribute('role', 'button');
  indicator.setAttribute('tabindex', '0');
  indicator.setAttribute('aria-label', t('fold.toggle'));
  indicator.setAttribute('aria-expanded', 'true');
}

/**
 * What a reading view adds to a section before post-processors see it (markdown.md §3 step 4.4):
 * heading and list collapse indicators, and list bullets.
 */
export function decorateSection(el: HTMLElement): void {
  const heading = el.firstElementChild;
  if (heading && /^H[1-6]$/.test(heading.nodeName)) {
    const indicator = createSpan({ cls: 'heading-collapse-indicator collapse-indicator collapse-icon' });
    decorateIndicator(indicator);
    heading.insertBefore(indicator, heading.firstChild);
  }
  for (const list of Array.from(el.querySelectorAll('ul'))) list.classList.add('has-list-bullet');
  for (const item of Array.from(el.querySelectorAll('li'))) {
    const parent = item.parentElement;
    if (!parent || (parent.nodeName !== 'UL' && parent.nodeName !== 'OL')) continue;
    // Not the list of footnotes, whose items are not list items of the note.
    if (parent.parentElement?.classList.contains('footnotes')) continue;
    let first: ChildNode | null = item.firstChild;
    if (parent.nodeName === 'UL') {
      const bullet = createSpan({ cls: 'list-bullet' });
      item.insertBefore(bullet, first);
      first = bullet.nextSibling;
    }
    if (item.querySelector(':scope > ul, :scope > ol')) {
      const indicator = createSpan({ cls: 'list-collapse-indicator collapse-indicator collapse-icon' });
      decorateIndicator(indicator);
      item.insertBefore(indicator, first);
    }
  }
}

/**
 * The reading mode of a Markdown view: one wrapper per top-level block, rendered a few at a time,
 * post-processed while detached, and attached only near the viewport (markdown.md §3-§5).
 */
export class MarkdownPreviewView extends MarkdownRenderer implements O.MarkdownPreviewView, I.MarkdownPreviewViewInternal {
  type: 'preview';
  owner: I.MarkdownPreviewOwner;
  /** `.markdown-reading-view`. */
  declare containerEl: HTMLElement;
  /** `.markdown-preview-view.markdown-rendered`: the scroller, and the element themes select on. */
  previewEl: HTMLElement;
  /** `.markdown-preview-sizer.markdown-preview-section`: parent of the section wrappers. */
  sizerEl: HTMLElement;
  /** Its bottom margin stands in for the sections detached above the first attached one. */
  pusherEl: HTMLElement;
  headerEl: HTMLElement;
  footerEl: HTMLElement;
  docId: string;
  /** The note text as last given to `set`. */
  text: string;
  /** The top-level blocks in document order (header and footer are not in this list). */
  sections: PreviewSection[];
  frontmatter: Record<string, unknown> | null;
  /** Classes currently on `previewEl` because of the note's `cssclasses`. */
  cssClasses: string[];

  private headerSection: PreviewSection;
  private footerSection: PreviewSection;
  private sectionByEl: WeakMap<Element, PreviewSection>;
  private hiddenByOwner: boolean;
  private renderHandle: number | null;
  private displayHandle: number | null;
  private scheduler: Scheduler;
  private layout: boolean;
  /** Promises of post-processors and embeds of the current content. */
  private pending: Array<Promise<unknown>>;
  private renderWaiters: Array<() => void>;
  private resizeObserver: ResizeObserver | null;
  private observed: Set<Element>;
  /** The box each section had when its slot was measured: what a resize notice is compared with. */
  private measuredBox = new WeakMap<PreviewSection, number>();
  /** Sections found without a layout box (hidden by a style): they take no room and are nobody's neighbour. */
  private boxless = new WeakSet<PreviewSection>();
  private droppedEls: HTMLElement[] = [];
  /**
   * What was first on screen at the end of the last display pass, and where. A reflow between two
   * passes (another width, an image that arrived, an edit) moves it before the next pass can look;
   * that pass puts it back if the reader has not scrolled meanwhile. `offset` is its top from the
   * scroller's top edge (the scroller itself may move on screen). `inside` is how much of the
   * section was above that edge, as a fraction of its height: at another width a paragraph wraps
   * differently, and it is the place in its text that stays at the edge. Never the header (title,
   * properties): what the reader opens there grows downwards, and nothing is above it. A block
   * that got so short that its old top would leave all of it above the edge is placed by that
   * fraction too; `origin` is then the offset it had before it got shorter, and its top returns
   * there when it grows back (a plugin drawing its output again).
   */
  private held: { section: PreviewSection; offset: number; inside: number; width: number; scrollTop: number; origin?: number } | null = null;
  /** A line to scroll to once the sections above it have a height. */
  private pendingScroll: number | null;
  private lastScroll: number;
  private pendingFolds: I.FoldInfo | null;
  private lastWidth: number;
  /** The line-break option the current sections were serialised with. */
  private lineBreaks: boolean;
  /** `text` was set (or must be parsed again) and `sections` does not reflect it yet. */
  private stale: boolean;
  private refreshUnresolved: O.Debouncer<[], void>;
  /** The find bar, built the first time it is asked for. */
  private search: PreviewSearch<PreviewSection> | null = null;
  private searchRefreshQueued = false;

  constructor(owner: I.MarkdownPreviewOwner) {
    const containerEl = createDiv({ cls: 'markdown-reading-view' });
    super(containerEl);
    this.type = 'preview';
    this.owner = owner;
    this.app = owner.app;
    this.hoverPopover = null;
    this.docId = createDocId();
    this.text = '';
    this.sections = [];
    this.frontmatter = null;
    this.cssClasses = [];
    this.sectionByEl = new WeakMap();
    this.hiddenByOwner = false;
    this.renderHandle = null;
    this.displayHandle = null;
    this.pending = [];
    this.renderWaiters = [];
    this.resizeObserver = null;
    this.observed = new Set();
    this.pendingScroll = null;
    this.lastScroll = 0;
    this.pendingFolds = null;
    this.lastWidth = 0;
    this.lineBreaks = true;
    this.stale = false;
    this.layout = hasLayoutEngine();
    // Animation frames where there is something to paint; a plain timer in a DOM without layout.
    this.scheduler =
      this.layout && typeof requestAnimationFrame === 'function'
        ? { request: (callback) => requestAnimationFrame(callback), cancel: (handle) => cancelAnimationFrame(handle) }
        : { request: (callback) => window.setTimeout(callback, 0), cancel: (handle) => window.clearTimeout(handle) };

    this.previewEl = containerEl.createDiv({ cls: 'markdown-preview-view markdown-rendered node-insert-event', attr: { tabindex: '-1' } });
    this.sizerEl = this.previewEl.createDiv({ cls: 'markdown-preview-sizer markdown-preview-section' });
    // Scroll position is kept by `updateDisplay` itself; the browser's own anchoring would add to it.
    this.sizerEl.style.setProperty('overflow-anchor', 'none');
    this.pusherEl = this.sizerEl.createDiv({ cls: 'markdown-preview-pusher' });
    this.pusherEl.style.width = '1px';
    this.pusherEl.style.height = '0.1px';
    this.pusherEl.style.marginBottom = '0px';
    this.headerEl = this.sizerEl.createDiv({ cls: 'mod-header mod-ui' });
    this.footerEl = this.sizerEl.createDiv({ cls: 'mod-footer mod-ui' });
    this.headerSection = this.edgeSection(this.headerEl);
    this.footerSection = this.edgeSection(this.footerEl);
    owner.contentEl.appendChild(containerEl);

    this.refreshUnresolved = debounce(() => this.markUnresolvedLinks(), 500, true);
    this.updateOptions();
    // Loaded from the start: `ctx.addChild` must load a render child at once (a plugin renders in
    // the child's `onload`), whether or not the owner ever adds this view to a component tree.
    this.load();
  }

  get file(): O.TFile {
    return this.owner.file as O.TFile;
  }

  /** Path of the note being shown, or `""`. */
  get path(): string {
    return this.owner.file?.path ?? '';
  }

  onload(): void {
    const { app } = this;
    const workspace = app.workspace as O.Workspace | undefined;
    const vault = app.vault as O.Vault | undefined;
    const cache = app.metadataCache as O.MetadataCache | undefined;
    if (workspace && typeof workspace.on === 'function') {
      // Fired by the plugin host after a plugin registered or removed a processor.
      this.registerEvent(asInternal(app).workspace.on('post-processor-change', () => this.rerender(true)));
      this.registerEvent(workspace.on('css-change', () => this.onCssChange()));
    }
    if (vault && typeof vault.on === 'function') {
      this.registerEvent(vault.on('create', () => this.refreshUnresolved()));
      this.registerEvent(vault.on('delete', () => this.refreshUnresolved()));
      this.registerEvent(vault.on('rename', () => this.refreshUnresolved()));
      this.registerEvent(asInternal(app).vault.on('config-changed', () => this.updateOptions()));
    }
    if (cache && typeof cache.on === 'function') {
      this.registerEvent(cache.on('resolved', () => this.refreshUnresolved()));
    }

    this.registerDomEvent(this.sizerEl, 'click', (event) => this.onClick(event));
    this.registerDomEvent(this.sizerEl, 'keydown', (event) => this.onKeydown(event));
    this.registerDomEvent(this.previewEl, 'scroll', () => this.onScroll(), { passive: true });
    // The user took over: a scroll position still waiting for layout no longer applies.
    this.registerDomEvent(this.previewEl, 'wheel', () => this.cancelPendingScroll(), { passive: true });
    this.registerDomEvent(this.previewEl, 'touchmove', () => this.cancelPendingScroll(), { passive: true });
    registerLinkDomEvents(this.sizerEl, {
      app,
      sourcePath: () => this.path,
      hoverParent: this.owner,
      source: 'preview',
      component: this,
    });

    if (typeof ResizeObserver === 'function') {
      this.resizeObserver = new ResizeObserver((entries) => this.onResize(entries));
      this.resizeObserver.observe(this.previewEl);
      this.register(() => {
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        this.observed.clear();
      });
    }
    this.register(() => {
      if (this.renderHandle !== null) this.scheduler.cancel(this.renderHandle);
      if (this.displayHandle !== null) this.scheduler.cancel(this.displayHandle);
      this.renderHandle = null;
      this.displayHandle = null;
      this.refreshUnresolved.cancel();
      this.flushWaiters();
    });
  }

  // ---------------------------------------------------------------------------------------------
  // MarkdownSubView / MarkdownViewMode
  // ---------------------------------------------------------------------------------------------

  get(): string {
    return this.text;
  }

  set(data: string, clear: boolean): void {
    if (clear) this.clear();
    this.text = String(data ?? '');
    // Parsing waits for the next frame in which the view can be seen: text set while the reading
    // view is hidden (every keystroke of the editor next to it) then costs nothing, and several
    // `set` calls in a row are parsed once.
    this.stale = true;
    this.queueRender();
    this.refreshSearch();
  }

  /** An open find bar counts again once the new content is rendered: its hits pointed into the old one. */
  private refreshSearch(): void {
    const search = this.search;
    // One recount per render, however many times the text was set before it.
    if (!search?.opened || this.searchRefreshQueued) return;
    this.searchRefreshQueued = true;
    void this.whenRendered().then(() => {
      this.searchRefreshQueued = false;
      search.refresh();
    });
  }

  clear(): void {
    // Hits point into the content that goes away.
    this.search?.close();
    this.flushDropped();
    for (const section of this.sections) this.dropSection(section);
    this.sections = [];
    this.text = '';
    this.stale = false;
    this.frontmatter = null;
    this.pending = [];
    this.pendingFolds = null;
    this.pendingScroll = null;
    this.lastScroll = 0;
    this.setCssClasses([]);
    // Every render child goes: the content they belonged to is gone.
    for (const child of this._children.slice()) this.removeChild(child);
    this.pusherEl.style.marginBottom = '0px';
    this.sizerEl.style.minHeight = '';
    if (this.layout) this.previewEl.scrollTop = 0;
    this.syncDom(() => true);
  }

  /**
   * `full`: every section is rebuilt and post-processed again (a processor was added or removed).
   * Otherwise the text is parsed again and only sections whose HTML changed are rebuilt.
   */
  rerender(full?: boolean): void {
    if (full) {
      // No longer equal to any HTML the parser produces, so nothing is reused.
      for (const section of this.sections) section.html = `${section.html}\u0000stale`;
    }
    this.stale = true;
    this.queueRender();
    this.refreshSearch();
  }

  show(): void {
    this.hiddenByOwner = false;
    this.containerEl.style.display = '';
    this.queueRender();
    this.queueDisplay();
  }

  hide(): void {
    this.hiddenByOwner = true;
    this.containerEl.style.display = 'none';
    this.search?.close();
  }

  /** The source line at the top of the viewport, with a fraction for the position inside its section. */
  getScroll(): number {
    if (!this.layout || !this.isVisible()) return this.pendingScroll ?? this.lastScroll;
    if (this.pendingScroll !== null) return this.pendingScroll;
    const top = this.previewEl.scrollTop - this.sizerOffset();
    let offset = 0;
    for (const section of this.visibleSections()) {
      const height = this.slot(section);
      if (offset + height > top && section.level !== 0) {
        const lines = section.end.line - section.start.line + 1;
        const inside = height > 0 ? Math.max(0, top - offset) / height : 0;
        return section.start.line + inside * lines;
      }
      offset += height;
    }
    return 0;
  }

  applyScroll(scroll: number): void {
    if (typeof scroll !== 'number' || !Number.isFinite(scroll)) return;
    this.lastScroll = scroll;
    this.pendingScroll = scroll;
    this.queueDisplay();
  }

  getEphemeralState(state: Record<string, unknown>): Record<string, unknown> {
    state.scroll = this.getScroll();
    return state;
  }

  setEphemeralState(state: Record<string, unknown>): void {
    if (!state || typeof state !== 'object') return;
    if (Object.hasOwn(state, 'scroll') && typeof state.scroll === 'number') this.applyScroll(state.scroll);
    if (typeof state.line === 'number' && state.line >= 0) {
      this.applyScroll(state.line);
      this.flashLine(state.line);
    }
  }

  getFoldInfo(): I.FoldInfo | null {
    this.ensureParsed();
    const folds: Array<{ from: number; to: number }> = [];
    this.sections.forEach((section, index) => {
      if (section.collapsed) {
        let last = section;
        for (let next = index + 1; next < this.sections.length && this.sections[next]!.level > section.level; next++) {
          last = this.sections[next]!;
        }
        folds.push({ from: section.start.line, to: Math.max(section.end.line, last.end.line) });
      }
      for (const item of Array.from(section.el.querySelectorAll('li.is-collapsed[data-line]'))) {
        const from = section.start.line + Number(item.getAttribute('data-line'));
        const nested = Array.from(item.querySelectorAll('li[data-line]'));
        const lastNested = nested[nested.length - 1];
        const to = lastNested ? section.start.line + Number(lastNested.getAttribute('data-line')) : from;
        folds.push({ from, to });
      }
    });
    if (folds.length === 0 && !this.pendingFolds) return null;
    if (folds.length === 0 && this.pendingFolds) return this.pendingFolds;
    folds.sort((a, b) => a.from - b.from);
    return { folds, lines: this.lineCount() };
  }

  applyFoldInfo(info: I.FoldInfo): void {
    if (!info || !Array.isArray(info.folds)) return;
    this.ensureParsed();
    this.pendingFolds = { folds: info.folds.map((fold) => ({ from: fold.from, to: fold.to })), lines: info.lines };
    for (const section of this.sections) this.applyPendingFolds(section);
    this.updateFoldVisibility();
    this.queueDisplay();
  }

  updateOptions(): void {
    let vault: I.VaultInternal | undefined;
    try {
      vault = asInternal(this.app).vault;
    } catch {
      vault = undefined;
    }
    for (const [cls, key, fallback, on] of READING_CONFIG_CLASSES) {
      const value = typeof vault?.getConfig === 'function' ? vault.getConfig(key) : undefined;
      this.previewEl.classList.toggle(cls, on(value === undefined ? fallback : value));
    }
    // The line-break option changes the HTML of paragraphs: parse again, rebuild what differs.
    if (this.text !== '' && lineBreaksOption(this.app) !== this.lineBreaks) {
      this.stale = true;
      this.queueRender();
    }
  }

  /** Opens the find bar. There is nothing to replace in rendered text, so `replace` only finds. */
  showSearch(_replace?: boolean): void {
    this.search ??= new PreviewSearch<PreviewSection>({
      containerEl: this.containerEl,
      scrollEl: this.previewEl,
      sections: () => this.sections,
      whenRendered: () => this.whenRendered(),
      reveal: (section) => {
        this.revealSection(section);
        this.applyScroll(section.start.line);
      },
    });
    this.search.open();
  }

  // ---------------------------------------------------------------------------------------------
  // Parsing and section bookkeeping
  // ---------------------------------------------------------------------------------------------

  private edgeSection(el: HTMLElement): PreviewSection {
    const zero: Loc = { line: 0, col: 0, offset: 0 };
    return { html: '', type: 'edge', level: 0, start: zero, end: zero, el, rendered: true, height: 0, measured: false, collapsed: false, hidden: false };
  }

  /** Brings `sections` up to date with `text` now, for callers that cannot wait for the next frame. */
  private ensureParsed(): void {
    if (this.stale) this.parse();
  }

  private parse(): void {
    this.stale = false;
    this.lineBreaks = lineBreaksOption(this.app);
    const parsed = parseNote(this.text, { lineBreaks: this.lineBreaks, dataLine: true });
    this.frontmatter = parsed.frontmatter;
    this.setCssClasses(parseFrontMatterCssClasses(parsed.frontmatter));

    // Reuse, in order, every section whose HTML string is unchanged: it keeps its element, its
    // post-processed content and its render children, and only takes the new line range.
    const old = this.sections;
    const byHtml = new Map<string, number[]>();
    old.forEach((section, index) => {
      const list = byHtml.get(section.html);
      if (list) list.push(index);
      else byHtml.set(section.html, [index]);
    });
    const used = new Set<number>();
    let cursor = 0;
    const next: PreviewSection[] = [];
    for (const incoming of parsed.sections) {
      const candidates = byHtml.get(incoming.html);
      let reuse = -1;
      if (candidates) {
        // The first unused one at or after the cursor keeps reused sections in document order.
        while (candidates.length > 0 && candidates[0]! < cursor) candidates.shift();
        if (candidates.length > 0) reuse = candidates.shift()!;
      }
      if (reuse !== -1) {
        const section = old[reuse]!;
        used.add(reuse);
        cursor = reuse + 1;
        section.start = incoming.start;
        section.end = incoming.end;
        section.level = incoming.level;
        section.type = incoming.type;
        next.push(section);
      } else {
        const el = createDiv();
        const section: PreviewSection = {
          html: incoming.html,
          type: incoming.type,
          level: incoming.level,
          start: incoming.start,
          end: incoming.end,
          el,
          rendered: false,
          height: 0,
          measured: false,
          collapsed: false,
          hidden: false,
        };
        this.sectionByEl.set(el, section);
        next.push(section);
      }
    }
    old.forEach((section, index) => {
      if (!used.has(index)) this.dropSection(section, true);
    });
    this.sections = next;
    this.pending = [];
    this.updateFoldVisibility();
  }

  private dropSection(section: PreviewSection, defer = false): void {
    this.sectionByEl.delete(section.el);
    this.unobserve(section.el);
    if (defer && this.layout && section.el.parentNode === this.sizerEl) this.droppedEls.push(section.el);
    else section.el.remove();
  }

  private flushDropped(): void {
    for (const el of this.droppedEls.splice(0)) el.remove();
  }

  private setCssClasses(classes: string[]): void {
    for (const cls of this.cssClasses) this.previewEl.classList.remove(cls);
    this.cssClasses = classes.filter((cls) => cls !== '' && !/\s/.test(cls));
    for (const cls of this.cssClasses) this.previewEl.classList.add(cls);
  }

  private lineCount(): number {
    let lines = 1;
    for (let index = 0; index < this.text.length; index++) {
      const code = this.text.charCodeAt(index);
      if (code === 10 || (code === 13 && this.text.charCodeAt(index + 1) !== 10)) lines++;
    }
    return lines;
  }

  /** The section whose wrapper contains `el` (attached or not), or `null`. */
  private sectionOf(el: Node | null): PreviewSection | null {
    for (let node: Node | null = el; node; node = node.parentNode) {
      if (node.nodeType !== 1) continue;
      const section = this.sectionByEl.get(node as Element);
      if (section) return section;
      if (node === this.sizerEl) return null;
    }
    return null;
  }

  private sectionAtLine(line: number): PreviewSection | null {
    let found: PreviewSection | null = null;
    for (const section of this.sections) {
      if (section.start.line > line) break;
      found = section;
    }
    return found ?? this.sections[0] ?? null;
  }

  // ---------------------------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------------------------

  /** Resolves when every section is rendered and every processor promise and embed has settled. */
  whenRendered(): Promise<void> {
    const idle = !this.stale && this.renderHandle === null && this.pending.length === 0 && this.sections.every((section) => section.rendered);
    if (!this._loaded || idle) return Promise.resolve();
    return new Promise((resolve) => this.renderWaiters.push(resolve));
  }

  private flushWaiters(): void {
    for (const resolve of this.renderWaiters.splice(0)) resolve();
  }

  /** Rendering waits while the view is hidden or has no box; `show()`, a resize or an insertion resumes it. */
  private isVisible(): boolean {
    if (this.hiddenByOwner) return false;
    if (!this.layout) return true;
    return this.previewEl.getClientRects().length > 0;
  }

  private queueRender(): void {
    if (!this._loaded || this.renderHandle !== null) return;
    this.renderHandle = this.scheduler.request(() => {
      this.renderHandle = null;
      this.renderStep();
    });
  }

  private queueDisplay(): void {
    if (!this._loaded || this.displayHandle !== null) return;
    this.displayHandle = this.scheduler.request(() => {
      this.displayHandle = null;
      this.updateDisplay();
    });
  }

  private renderStep(): void {
    if (!this.isVisible()) return;
    const started = performance.now();
    this.ensureParsed();
    let done = 0;
    let remaining = false;
    for (const section of this.renderOrder()) {
      if (section.rendered) continue;
      if (done >= MIN_SECTIONS_PER_STEP && performance.now() - started > STEP_BUDGET_MS) {
        remaining = true;
        break;
      }
      this.renderSection(section);
      done++;
    }
    this.updateDisplay();
    if (remaining) this.queueRender();
    else this.finishRender();
  }

  /**
   * Document order, starting at what has to be on screen first: the section a pending scroll
   * position points at, otherwise the one the reader has scrolled to. A long note is rendered over
   * many frames, and its full height is scrollable from the first one; rendering strictly from the
   * top left the screen empty until the rendering had worked its way down to the viewport.
   */
  private renderOrder(): PreviewSection[] {
    let index = -1;
    if (this.pendingScroll !== null) {
      if (this.pendingScroll > 0) {
        const target = this.sectionAtLine(Math.floor(this.pendingScroll));
        index = target ? this.sections.indexOf(target) : -1;
      }
    } else {
      index = this.sectionIndexInView();
    }
    if (index <= 0) return this.sections;
    return [...this.sections.slice(index), ...this.sections.slice(0, index)];
  }

  /** Index of the first section that reaches into the viewport, by the heights known so far; 0 at the top. */
  private sectionIndexInView(): number {
    if (!this.layout || this.previewEl.scrollTop <= 0) return 0;
    const top = this.previewEl.scrollTop - this.sizerOffset();
    if (top <= 0) return 0;
    let offset = 0;
    for (const section of this.allSections()) {
      if (section.hidden) continue;
      offset += this.slot(section);
      if (offset > top) return Math.max(0, this.sections.indexOf(section));
    }
    return 0;
  }

  private renderSection(section: PreviewSection): void {
    const el = section.el;
    try {
      el.appendChild(sanitizeSection(section.html));
      const first = el.firstChild;
      if (first && first.nodeType === 1) el.classList.add(`el-${first.nodeName.toLowerCase()}`);
      decorateSection(el);

      const ctx = this.createContext(section);
      runPostProcessors(el, ctx);

      // Embeds load after every processor has seen the section (markdown.md §4.6).
      const trail = findEmbedTrail(this.containerEl, this.owner);
      const app = this.app;
      ctx.promises.push(
        ...loadEmbeds(el, {
          app,
          component: this,
          sourcePath: this.path,
          depth: trail?.depth ?? 0,
          ancestors: trail?.ancestors ?? [],
          displayMode: false,
          render: (text, target, source, owner) => MarkdownRenderer.render(app, text, target, source, owner),
        }),
      );
      this.markUnresolvedIn(el);
      this.applyPendingFolds(section);

      if (ctx.promises.length > 0) {
        const settled = settleAll(ctx.promises).then(() => {
          // Whatever arrived late may have changed the section's height.
          if (this.sectionByEl.get(el) !== section) return;
          section.measured = false;
          this.queueDisplay();
        });
        this.pending.push(settled);
      }
    } catch (error) {
      console.error(error);
    }
    section.rendered = true;
  }

  private finishRender(): void {
    const pending = this.pending;
    void settleAll(pending).then(() => {
      // A newer `set` started another pass; that one finishes for everybody.
      if (pending !== this.pending || !this._loaded) return;
      if (this.stale || this.renderHandle !== null || this.sections.some((section) => !section.rendered)) return;
      this.pending = [];
      this.removeOrphanChildren();
      this.flushWaiters();
    });
  }

  private createContext(section: PreviewSection): I.MarkdownPostProcessorContextInternal {
    // A plain object with exactly the observed keys; no `displayMode` in a reading view.
    const ctx: I.MarkdownPostProcessorContextInternal = {
      docId: this.docId,
      sourcePath: this.path,
      frontmatter: this.frontmatter,
      promises: [],
      addChild: (child: O.MarkdownRenderChild): void => {
        this.addChild(child);
      },
      getSectionInfo: (el: HTMLElement): O.MarkdownSectionInformation | null => this.getSectionInfo(el),
      replace: (text: string): void => {
        this.ensureParsed();
        const current = this.sectionByEl.get(section.el);
        if (!current) return;
        this.changeText(this.text.slice(0, current.start.offset) + String(text) + this.text.slice(current.end.offset));
      },
      containerEl: this.sizerEl,
      el: section.el,
    };
    const trail = findEmbedTrail(this.containerEl, this.owner);
    setRenderHooks(ctx, {
      app: this.app,
      component: this,
      isView: true,
      depth: trail?.depth ?? 0,
      ancestors: trail?.ancestors ?? [],
      replaceCode: (el, dataLine, _source, replacement) => {
        this.ensureParsed();
        const current = this.sectionOf(el);
        if (!current || dataLine === null) return;
        const changed = replaceCodeBlock(this.text, current.start.line + dataLine, current.end.line, replacement);
        if (changed !== null) this.changeText(changed);
      },
    });
    return ctx;
  }

  /** `ctx.getSectionInfo`: the whole note text and the section's first and last line, inclusive. */
  getSectionInfo(el: HTMLElement): O.MarkdownSectionInformation | null {
    this.ensureParsed();
    const section = this.sectionOf(el);
    if (!section) return null;
    return { text: this.text, lineStart: section.start.line, lineEnd: section.end.line };
  }

  /** The view itself changed the note (a task box, `ctx.replace`): tell the owner, show the result. */
  private changeText(text: string): void {
    if (text === this.text) return;
    this.owner.onPreviewDataChange?.(text);
    this.set(text, false);
  }

  /** Whether an event target is this view's own content, not that of a reading view nested in an embed. */
  private isOwnTarget(target: Element): boolean {
    return target.closest('.markdown-preview-view') === this.previewEl;
  }

  /**
   * Unloads every child whose element is no longer in one of the current sections. Runs when a
   * render pass is complete, so a changed section's new child has loaded before the old one goes.
   */
  private removeOrphanChildren(): void {
    for (const child of this._children.slice()) {
      const el = (child as unknown as { containerEl?: unknown }).containerEl;
      if (!(el instanceof Node)) continue;
      if (!this.ownsElement(el)) this.removeChild(child);
    }
  }

  private ownsElement(el: Node): boolean {
    for (let node: Node | null = el; node; node = node.parentNode) {
      if (node === this.sizerEl || node === this.previewEl || node === this.containerEl) return true;
      if (node.nodeType !== 1) continue;
      if (this.sectionByEl.has(node as Element)) return true;
      // Inside a nested reading view (a note embed): that embed owns its own children.
      if ((node as Element).classList.contains('markdown-preview-view')) return false;
    }
    return false;
  }

  // ---------------------------------------------------------------------------------------------
  // Unresolved links
  // ---------------------------------------------------------------------------------------------

  private markUnresolvedIn(el: HTMLElement): void {
    const cache = this.app.metadataCache as O.MetadataCache | undefined;
    if (!cache || typeof cache.getFirstLinkpathDest !== 'function') return;
    const sourcePath = this.path;
    for (const link of Array.from(el.querySelectorAll('a.internal-link'))) {
      // Links of an embedded note belong to that note.
      const scope = link.closest('.markdown-preview-view, .internal-embed');
      if (scope && scope !== this.previewEl && el.contains(scope)) continue;
      const linkpath = getLinkpath(link.getAttribute('data-href') ?? '');
      // Only the file part decides; a missing heading or block does not make a link unresolved.
      const resolved = linkpath === '' || cache.getFirstLinkpathDest(linkpath, sourcePath) !== null;
      link.classList.toggle('is-unresolved', !resolved);
    }
  }

  private markUnresolvedLinks(): void {
    if (!this._loaded) return;
    for (const section of this.sections) {
      if (section.rendered) this.markUnresolvedIn(section.el);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Folding
  // ---------------------------------------------------------------------------------------------

  private updateFoldVisibility(): void {
    let hideAbove: number | null = null;
    for (const section of this.sections) {
      if (hideAbove !== null && section.level > hideAbove) {
        section.hidden = true;
        continue;
      }
      hideAbove = null;
      section.hidden = false;
      if (section.collapsed) hideAbove = section.level;
    }
  }

  private setHeadingCollapsed(section: PreviewSection, collapsed: boolean): void {
    section.collapsed = collapsed;
    section.el.classList.toggle('is-collapsed', collapsed);
    const indicator = section.el.querySelector('.heading-collapse-indicator');
    indicator?.classList.toggle('is-collapsed', collapsed);
    indicator?.setAttribute('aria-expanded', String(!collapsed));
  }

  private setItemCollapsed(item: Element, collapsed: boolean): void {
    item.classList.toggle('is-collapsed', collapsed);
    const indicator = item.querySelector(':scope > .list-collapse-indicator');
    indicator?.classList.toggle('is-collapsed', collapsed);
    indicator?.setAttribute('aria-expanded', String(!collapsed));
  }

  private toggleFold(indicator: Element): void {
    const section = this.sectionOf(indicator);
    if (!section) return;
    if (indicator.classList.contains('heading-collapse-indicator')) {
      this.setHeadingCollapsed(section, !section.collapsed);
      this.updateFoldVisibility();
    } else {
      const item = indicator.closest('li');
      if (item) this.setItemCollapsed(item, !item.classList.contains('is-collapsed'));
      section.measured = false;
    }
    this.pendingFolds = null;
    this.updateDisplay();
  }

  /** Applies the folds of `applyFoldInfo` that fall into a section, once it is rendered. */
  private applyPendingFolds(section: PreviewSection): void {
    const info = this.pendingFolds;
    if (!info) return;
    for (const fold of info.folds) {
      if (fold.from < section.start.line || fold.from > section.end.line) continue;
      if (section.level < 7 && fold.from === section.start.line) {
        this.setHeadingCollapsed(section, true);
      } else if (section.rendered || section.el.firstChild) {
        const item = section.el.querySelector(`li[data-line="${fold.from - section.start.line}"]`);
        if (item && item.querySelector(':scope > .list-collapse-indicator')) this.setItemCollapsed(item, true);
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------------------------

  private onClick(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || !this.isOwnTarget(target)) return;
    // Line numbers below must be those of the text as it is now.
    this.ensureParsed();

    const indicator = target.closest('.collapse-indicator');
    if (indicator && this.sizerEl.contains(indicator) && indicator.matches('.heading-collapse-indicator, .list-collapse-indicator')) {
      event.preventDefault();
      this.toggleFold(indicator);
      return;
    }

    if (target instanceof HTMLInputElement && target.classList.contains('task-list-item-checkbox')) {
      const section = this.sectionOf(target);
      if (!section || !target.hasAttribute('data-line')) return;
      event.preventDefault();
      const changed = toggleTaskOnLine(this.text, section.start.line + Number(target.getAttribute('data-line')));
      if (changed !== null) this.changeText(changed);
      return;
    }

    const footnote = target.closest('a.footnote-link');
    if (footnote && this.sizerEl.contains(footnote)) {
      event.preventDefault();
      this.scrollToId((footnote.getAttribute('href') ?? '').replace(/^#/, ''));
    }
  }

  private onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || !this.isOwnTarget(target) || !target.matches('.heading-collapse-indicator, .list-collapse-indicator')) return;
    event.preventDefault();
    this.toggleFold(target);
  }

  private onScroll(): void {
    this.queueDisplay();
    this.owner.onMarkdownScroll?.();
  }

  private cancelPendingScroll(): void {
    if (this.pendingScroll !== null) {
      this.lastScroll = this.pendingScroll;
      this.pendingScroll = null;
    }
  }

  private onResize(entries: ResizeObserverEntry[]): void {
    let changed = false;
    for (const entry of entries) {
      if (entry.target === this.previewEl) {
        const width = entry.contentRect.width;
        // A different width reflows everything: every measured height is stale.
        if (Math.abs(width - this.lastWidth) > 0.5) {
          this.lastWidth = width;
          for (const section of this.allSections()) section.measured = false;
        }
        changed = true;
        continue;
      }
      const section = this.sectionByEl.get(entry.target) ?? (entry.target === this.headerEl ? this.headerSection : entry.target === this.footerEl ? this.footerSection : null);
      if (section) {
        // Observing an element reports its size once, changed or not. A section that was measured at
        // this very size has nothing new to tell: taking the notice for a change measured it again,
        // which could attach it again, which observed it again: a pass on every frame of an idle note.
        const box = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
        const known = this.measuredBox.get(section);
        if (section.measured && known !== undefined && Math.abs(box - known) <= 0.5) continue;
        section.measured = false;
        changed = true;
      }
    }
    if (!changed) return;
    // Becoming visible (a box where there was none) also lands here: pick the rendering up again.
    this.queueRender();
    this.queueDisplay();
  }

  private onCssChange(): void {
    for (const section of this.sections) {
      if (section.rendered && section.el.isConnected) refreshCalloutIcons(section.el);
      section.measured = false;
    }
    this.queueDisplay();
  }

  /** Scrolls to the element with this id, wherever its section is, and flashes it. */
  private scrollToId(id: string): void {
    if (!id) return;
    for (const section of this.sections) {
      const target = Array.from(section.el.querySelectorAll('[id]')).find((el) => el.id === id);
      if (!target) continue;
      // A click on a link is the reader taking over from a scroll position still being settled.
      this.cancelPendingScroll();
      this.revealSection(section);
      // Detached: go to where its section is first, so that the window takes it in.
      if (this.layout && !target.isConnected) this.previewEl.scrollTop = this.sizerOffset() + this.scrollTopForLine(section.start.line, this.visibleSections());
      this.updateDisplay();
      if (this.layout && target.isConnected) (target as HTMLElement).scrollIntoView({ block: 'center' });
      this.flash(target as HTMLElement);
      return;
    }
  }

  /** Unfolds the headings that hide a section. */
  private revealSection(section: PreviewSection): void {
    if (!section.hidden) return;
    const index = this.sections.indexOf(section);
    for (let before = index - 1; before >= 0; before--) {
      const candidate = this.sections[before]!;
      if (candidate.collapsed && candidate.level < section.level) this.setHeadingCollapsed(candidate, false);
    }
    this.updateFoldVisibility();
  }

  private flashLine(line: number): void {
    const section = this.sectionAtLine(line);
    if (!section) return;
    this.revealSection(section);
    this.flash(section.el);
  }

  private flash(el: HTMLElement): void {
    el.classList.add('is-flashing');
    window.setTimeout(() => el.classList.remove('is-flashing'), FLASH_MS);
  }

  // ---------------------------------------------------------------------------------------------
  // Virtual display
  // ---------------------------------------------------------------------------------------------

  private allSections(): PreviewSection[] {
    return [this.headerSection, ...this.sections, this.footerSection];
  }

  private visibleSections(): PreviewSection[] {
    return this.allSections().filter((section) => !section.hidden);
  }

  private slot(section: PreviewSection): number {
    if (section.measured) return section.height;
    // Header and footer are usually short or empty; a block of text is about a line and a half.
    return section.level === 0 ? 0 : ESTIMATED_HEIGHT;
  }

  /** Distance from the top of the scroller's content to the top of the sizer's content box. */
  private sizerOffset(): number {
    return this.sizerEl.getBoundingClientRect().top - this.previewEl.getBoundingClientRect().top + this.previewEl.scrollTop;
  }

  private observe(el: Element): void {
    if (!this.resizeObserver || this.observed.has(el)) return;
    this.observed.add(el);
    this.resizeObserver.observe(el);
  }

  private unobserve(el: Element): void {
    if (!this.observed.delete(el)) return;
    this.resizeObserver?.unobserve(el);
  }

  /** Makes the sizer's children exactly the wanted sections, in order, moving as little as possible. */
  private syncDom(want: (section: PreviewSection) => boolean): void {
    let cursor: ChildNode | null = this.pusherEl.nextSibling;
    for (const section of this.allSections()) {
      const el = section.el;
      if (want(section)) {
        if (el === cursor) {
          cursor = cursor.nextSibling;
        } else {
          const firstTime = !el.isConnected;
          this.sizerEl.insertBefore(el, cursor);
          // Callout icons defined in CSS can only be read once the element is in the document.
          if (firstTime && section.level !== 0 && el.isConnected) refreshCalloutIcons(el);
        }
        this.observe(el);
      } else if (el.parentNode === this.sizerEl) {
        if (el === cursor) cursor = cursor.nextSibling;
        this.unobserve(el);
        el.remove();
      }
    }
  }

  /**
   * Decides which sections are attached. Without a layout engine every rendered section is; with
   * one, only those within three viewports of the viewport (at least 2000px), plus a batch of
   * sections that still need their height measured (markdown.md §3 step 5).
   */
  private updateDisplay(): void {
    if (!this._loaded) return;
    if (!this.layout) {
      this.flushDropped();
      this.syncDom((section) => section.rendered && !section.hidden);
      return;
    }
    if (!this.isVisible()) return;

    const scroller = this.previewEl;
    const visible = this.visibleSections();

    // 1. Remember where something on screen is, to put it back there after the DOM changed.
    //    Only a section that is on screen can be that: after a jump (the scroll bar, a link) the
    //    first attached section below the top edge belongs to the place the reader left, far below
    //    the viewport, and holding on to it would carry the scroll position back there.
    const scrollerRect = scroller.getBoundingClientRect();
    const scrollerTop = scrollerRect.top;
    let anchor: PreviewSection | null = null;
    let anchorTop = 0;
    const held = this.held;
    this.held = null;
    let origin: number | null = null;
    if (this.pendingScroll === null && held && held.section.el.parentNode === this.sizerEl && !held.section.hidden && this.sectionByEl.get(held.section.el) === held.section && Math.abs(scroller.scrollTop - held.scrollTop) < 0.5 && held.section.el.getClientRects().length > 0) {
      anchor = held.section;
      // Where it was. At another width, the same place in its text instead; that also when keeping
      // the top would leave all of it above the edge (it got shorter): nothing on screen would be
      // left to hold on to. A change inside it below the edge (an item folded, an image that
      // arrived) leaves its top where it is.
      const height = held.section.el.getBoundingClientRect().height;
      const widthChanged = Math.abs(scrollerRect.width - held.width) > 0.5;
      if (!widthChanged && held.origin !== undefined && held.origin + height > 1) {
        // It got shorter, then grew back: its top goes where it was before it got shorter,
        // instead of the block growing downwards from where the short one was put.
        anchorTop = scrollerTop + held.origin;
      } else {
        const reflowed = widthChanged || held.offset + height <= 1;
        anchorTop = scrollerTop + (held.inside > 0 && reflowed ? -held.inside * height : held.offset);
        if (!widthChanged) origin = held.origin ?? (held.inside > 0 && reflowed ? held.offset : null);
      }
    } else if (this.pendingScroll === null) {
      for (const section of visible) {
        if (section.el.parentNode !== this.sizerEl || section.level === 0) continue;
        const rect = section.el.getBoundingClientRect();
        // No box: hidden by a style (the frontmatter block). Nothing to hold on to.
        if (rect.width === 0 && rect.height === 0) continue;
        if (rect.bottom > scrollerTop) {
          if (rect.top < scrollerRect.bottom) {
            anchor = section;
            anchorTop = rect.top;
          }
          break;
        }
      }
    }

    this.flushDropped();

    // 2. A scroll position waiting for layout decides where the window is.
    let scrollTop = scroller.scrollTop;
    const offset = this.sizerOffset();
    if (this.pendingScroll !== null) scrollTop = this.scrollTopForLine(this.pendingScroll, visible) + offset;

    // 3. The window, and a batch of sections to measure.
    const viewport = scroller.clientHeight;
    const extra = Math.max(viewport * WINDOW_VIEWPORTS, WINDOW_MIN_PX);
    const from = scrollTop - offset - extra;
    const to = scrollTop - offset + viewport + extra;
    const selection = this.selectionSections();
    const wanted = new Set<PreviewSection>();
    /** Where a section starts, by the heights known at the moment of the call. */
    const modelTop = (target: PreviewSection): number => {
      let at = 0;
      for (const section of visible) {
        if (section === target) break;
        at += this.slot(section);
      }
      return at;
    };
    const anchorModelTop = anchor ? modelTop(anchor) : 0;
    let top = 0;
    let measuring = 0;
    for (const section of visible) {
      const height = this.slot(section);
      if (section.rendered) {
        const inWindow = top + height >= from && top <= to;
        if (inWindow || selection.has(section)) wanted.add(section);
        else if (!section.measured && measuring < MEASURE_BATCH) {
          wanted.add(section);
          measuring++;
        }
      }
      top += height;
    }
    this.syncDom((section) => wanted.has(section));

    // 4. Measure what is attached and unmeasured: one layout for the whole batch.
    this.setPusher(visible);
    let changed = false;
    let previousBottom: number | null = null;
    let previousAttached = false;
    let seenAttached = false;
    const pusherRect = this.pusherEl.getBoundingClientRect();
    const pusherBottom = pusherRect.bottom + (Number.parseFloat(this.pusherEl.style.marginBottom) || 0);
    for (const section of visible) {
      if (section.el.parentNode !== this.sizerEl) {
        previousAttached = false;
        continue;
      }
      const rect = section.el.getBoundingClientRect();
      // A section a style hides (the frontmatter block) has no box: its rectangle is all zeros,
      // which is not a place. It takes no room and the next section does not start at it; measured
      // against it, that one's slot came out as its distance from the top of the window.
      if (rect.width === 0 && rect.height === 0 && section.el.getClientRects().length === 0) {
        if (!section.measured) {
          if (section.height > 0.5) changed = true;
          section.height = 0;
          section.measured = true;
          this.measuredBox.set(section, 0);
        }
        this.boxless.add(section);
        continue;
      }
      this.boxless.delete(section);
      if (!section.measured) {
        // The slot runs from the previous section's bottom to this one's, so that margins between
        // sections are counted exactly once. The first attached one starts at the pusher; one that
        // follows a gap has only its own box to go by. A gap is what the stand-ins say it is: a
        // section that carries a run's height as its margin (setPusher) follows one, also when
        // the only thing attached before it has no box.
        const afterGap = seenAttached || section.el.style.marginTop !== '';
        const startsAt = previousAttached ? previousBottom! : afterGap ? rect.top : pusherBottom;
        const height = Math.max(0, rect.bottom - startsAt);
        if (Math.abs(height - section.height) > 0.5) changed = true;
        section.height = height;
        section.measured = true;
        this.measuredBox.set(section, rect.height);
      }
      previousAttached = true;
      seenAttached = true;
      previousBottom = rect.bottom;
    }

    // 5. Drop what was attached only to be measured, then size the stand-ins. Measuring gave the
    //    sections above the viewport their real heights, so everything below them now starts further
    //    down: the window moves along with what is on screen. Kept where it was, it dropped the very
    //    sections the reader is looking at (and the anchor with them) for a frame.
    if (measuring > 0) {
      let keepFrom = from;
      let keepTo = to;
      if (this.pendingScroll !== null) {
        const target = this.scrollTopForLine(this.pendingScroll, visible);
        keepFrom = target - extra;
        keepTo = target + viewport + extra;
      } else if (anchor) {
        const shift = modelTop(anchor) - anchorModelTop;
        keepFrom += shift;
        keepTo += shift;
      }
      let position = 0;
      const keep = new Set<PreviewSection>();
      for (const section of visible) {
        const height = this.slot(section);
        if (section.rendered && ((position + height >= keepFrom && position <= keepTo) || selection.has(section) || section === anchor)) keep.add(section);
        position += height;
      }
      this.syncDom((section) => keep.has(section));
    }
    this.setPusher(visible);
    let total = 0;
    for (const section of visible) total += this.slot(section);
    this.sizerEl.style.minHeight = `${Math.ceil(total)}px`;

    // 6. Put the scroll position where it belongs.
    if (this.pendingScroll !== null) {
      const target = this.scrollTopForLine(this.pendingScroll, visible) + this.sizerOffset();
      scroller.scrollTop = target;
      const line = Math.floor(this.pendingScroll);
      const settled = this.sections.every((section) => section.start.line > line || (section.rendered && (section.measured || section.hidden)));
      if (settled && !changed) {
        this.lastScroll = this.pendingScroll;
        this.pendingScroll = null;
      }
    } else if (anchor && anchor.el.parentNode === this.sizerEl) {
      const delta = anchor.el.getBoundingClientRect().top - anchorTop;
      if (Math.abs(delta) > 0.5) scroller.scrollTop += delta;
    }
    // Remember what is on screen now, before anything outside this pass can move it (a reflow,
    // an image, an edit): the next pass holds it where it is now if nothing scrolled meanwhile.
    if (this.pendingScroll === null) {
      const box = scroller.getBoundingClientRect();
      if (origin !== null && anchor && anchor.el.parentNode === this.sizerEl && anchor.el.getClientRects().length > 0) {
        // The same section stays held, also with no height left (emptied): what fills it again
        // grows from where it was.
        const rect = anchor.el.getBoundingClientRect();
        const inside = rect.top < box.top && rect.height > 0 ? (box.top - rect.top) / rect.height : 0;
        this.held = { section: anchor, offset: rect.top - box.top, inside, width: box.width, scrollTop: scroller.scrollTop, origin };
      } else for (const section of visible) {
        if (section.el.parentNode !== this.sizerEl) continue;
        const rect = section.el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        if (rect.bottom > box.top) {
          if (section.level !== 0 && rect.top < box.bottom) {
            const inside = rect.top < box.top && rect.height > 0 ? (box.top - rect.top) / rect.height : 0;
            this.held = { section, offset: rect.top - box.top, inside, width: box.width, scrollTop: scroller.scrollTop };
          }
          break;
        }
      }
    }

    // More to measure, or heights that moved the window: another pass on the next frame.
    if (changed || this.sections.some((section) => section.rendered && !section.hidden && !section.measured)) this.queueDisplay();
  }

  /**
   * Sizes the stand-ins for what is not attached. The pusher's margin stands for everything above
   * the first attached section. Attached sections need not be neighbours (one holding the text
   * selection stays wherever it is; a batch is attached only to be measured): each one that follows
   * a run of detached sections carries that run's height as its own top margin. Without it the
   * window's sections were laid out straight after a selection far above them, off the screen.
   */
  private setPusher(visible: PreviewSection[]): void {
    let above = 0;
    let gap = 0;
    let seenAttached = false;
    for (const section of visible) {
      if (section.el.parentNode !== this.sizerEl) {
        if (seenAttached) gap += this.slot(section);
        else above += this.slot(section);
        continue;
      }
      // A section without a box cannot carry a margin and starts no run: the one after it does.
      // What was box-less when last measured may have a box again (a snippet turned off, another
      // theme): then it is a section like any other, so the box is looked at, not only remembered.
      // Straight after an attached section the answer changes nothing, and looking costs a layout.
      if (this.boxless.has(section) && ((seenAttached && gap === 0) || section.el.getClientRects().length === 0)) {
        if (section.el.style.marginTop !== '') section.el.style.marginTop = '';
        continue;
      }
      const margin = seenAttached && gap > 0 ? `${gap}px` : '';
      if (section.el.style.marginTop !== margin) section.el.style.marginTop = margin;
      seenAttached = true;
      gap = 0;
    }
    // Nothing attached at all: the stand-in is the minimum height alone.
    if (!seenAttached) above = 0;
    this.pusherEl.style.marginBottom = `${above}px`;
  }

  private scrollTopForLine(line: number, visible: PreviewSection[]): number {
    let top = 0;
    let result = 0;
    for (const section of visible) {
      const height = this.slot(section);
      if (section.level !== 0) {
        if (section.start.line > line) break;
        const lines = section.end.line - section.start.line + 1;
        const inside = Math.min(1, Math.max(0, (line - section.start.line) / lines));
        result = top + inside * height;
      }
      top += height;
    }
    return result;
  }

  /** Sections that hold part of the current text selection stay attached. */
  private selectionSections(): Set<PreviewSection> {
    const out = new Set<PreviewSection>();
    const selection = typeof window.getSelection === 'function' ? window.getSelection() : null;
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return out;
    for (const node of [selection.anchorNode, selection.focusNode]) {
      const section = this.sectionOf(node);
      if (section) out.add(section);
    }
    return out;
  }
}
