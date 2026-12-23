// Find in the reading view. The view keeps every section rendered but attaches only those near
// the viewport, so the search walks the sections' own elements (attached or not), brings the
// section of a hit into view, and paints the hits with the CSS Custom Highlight API: the rendered
// DOM, which plugins post-process and themes select on, is never changed.
import { foldText } from '@shared/text/fold.ts';
import { setIcon } from '../icons/icons';
import { t } from './strings';

/** What the search needs from one top-level block of the view. */
export interface SearchableSection {
  el: HTMLElement;
}

export interface PreviewSearchHost<S extends SearchableSection = SearchableSection> {
  /** The bar is put into this element, above the scroller. */
  containerEl: HTMLElement;
  /** The scrolling element. */
  scrollEl: HTMLElement;
  /** The blocks in document order, rendered or not. */
  sections(): S[];
  /** Resolves when every block has its content. */
  whenRendered(): Promise<void>;
  /** Makes the block part of the document (unfolds what hides it, scrolls it near the viewport). */
  reveal(section: S): void;
}

interface Hit {
  section: number;
  /** Offsets into the section's searched text. */
  start: number;
  end: number;
}

interface SectionText {
  folded: string;
  nodes: Text[];
  /** Start offset of each node in `folded`, then the total length. */
  starts: number[];
}

/** Text that is in the DOM but never on screen, or is a control. */
const SKIPPED = 'button, style, script, template, .frontmatter, .frontmatter-container, mjx-assistive-mml, .sr-only, .copy-code-button';
/** Ranges handed to the highlight registry at most; beyond that only the current hit is painted. */
const MAX_PAINTED = 2000;
const HIGHLIGHT_ALL = 'hakdoc-find';
const HIGHLIGHT_CURRENT = 'hakdoc-find-current';
/** Typing pauses this long before a long note is searched again. */
const TYPING_DELAY = 60;
/** Where a hit is put: this far below the bar, as a share of what is visible. */
const TARGET_SHARE = 0.3;

interface HighlightRegistry {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}

function registry(win: Window): { highlights: HighlightRegistry; Highlight: new (...ranges: Range[]) => unknown } | null {
  const css = (win as unknown as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  const Highlight = (win as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  return css?.highlights && Highlight ? { highlights: css.highlights, Highlight } : null;
}

/** The search that currently owns the two highlight names (they are global to the document). */
let painter: PreviewSearch | null = null;

function collect(el: HTMLElement): SectionText {
  const doc = el.ownerDocument;
  const walker = doc.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.nodeValue ?? '';
    if (value === '' || node.parentElement?.closest(SKIPPED)) continue;
    nodes.push(node as Text);
    starts.push(text.length);
    text += value;
  }
  starts.push(text.length);
  return { folded: foldText(text), nodes, starts };
}

/** The node and the offset inside it for an offset into the section's text. `end`: prefer the node the offset ends in. */
function locate(text: SectionText, offset: number, end: boolean): { node: Text; offset: number } | null {
  const { nodes, starts } = text;
  let low = 0;
  let high = nodes.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((starts[middle] as number) <= offset) low = middle;
    else high = middle - 1;
  }
  // An end that falls on a node boundary belongs to the node before it.
  if (end && low > 0 && starts[low] === offset) low--;
  const node = nodes[low];
  return node ? { node, offset: offset - (starts[low] as number) } : null;
}

export class PreviewSearch<S extends SearchableSection = SearchableSection> {
  readonly containerEl: HTMLElement;
  readonly inputEl: HTMLInputElement;
  private readonly host: PreviewSearchHost<S>;
  private readonly countEl: HTMLElement;
  private hits: Hit[] = [];
  private texts: Array<SectionText | null> = [];
  private sections: S[] = [];
  private current = -1;
  private isOpen = false;
  private typingTimer = 0;
  private paintHandle = 0;
  private readonly onScroll = (): void => this.schedulePaint();

  constructor(host: PreviewSearchHost<S>) {
    this.host = host;
    this.containerEl = createDiv({ cls: 'document-search-container', attr: { role: 'search' } });
    const searchEl = this.containerEl.createDiv('document-search');
    const inputContainerEl = searchEl.createDiv('search-input-container document-search-input');
    this.inputEl = inputContainerEl.createEl('input', {
      type: 'search',
      attr: { enterkeyhint: 'search', spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off', dir: 'auto', placeholder: t('find.placeholder'), 'aria-label': t('find.placeholder') },
    });
    const clearEl = inputContainerEl.createDiv({ cls: 'search-input-clear-button', attr: { 'aria-label': t('find.clear'), role: 'button' } });
    this.countEl = searchEl.createDiv({ cls: 'document-search-count', attr: { 'aria-live': 'polite' } });
    const buttonsEl = searchEl.createDiv('document-search-buttons');
    const previousEl = this.button(buttonsEl, 'lucide-chevron-up', t('find.previous'));
    const nextEl = this.button(buttonsEl, 'lucide-chevron-down', t('find.next'));
    const closeEl = this.button(searchEl, 'lucide-x', t('find.close'));
    closeEl.addClass('document-search-close-button');

    // A press on a control must not take the focus (and with it the phone's keyboard) from the field.
    for (const el of [clearEl, previousEl, nextEl]) el.addEventListener('pointerdown', (evt) => evt.preventDefault());
    clearEl.addEventListener('click', () => {
      this.inputEl.value = '';
      this.inputEl.focus();
      this.search(false);
    });
    previousEl.addEventListener('click', () => this.step(-1));
    nextEl.addEventListener('click', () => this.step(1));
    closeEl.addEventListener('click', () => this.close());
    this.inputEl.addEventListener('input', () => {
      window.clearTimeout(this.typingTimer);
      this.typingTimer = window.setTimeout(() => this.search(false), TYPING_DELAY);
    });
    this.containerEl.addEventListener('keydown', (evt) => {
      if (evt.isComposing) return;
      if (evt.key === 'Escape') {
        evt.preventDefault();
        evt.stopPropagation();
        this.close();
      } else if (evt.key === 'Enter' && evt.target === this.inputEl) {
        evt.preventDefault();
        evt.stopPropagation();
        window.clearTimeout(this.typingTimer);
        // Enter right after typing first searches for what was typed.
        if (this.searched !== this.inputEl.value) this.search(false);
        else this.step(evt.shiftKey ? -1 : 1);
      }
    });
  }

  /** The query the hits belong to. */
  private searched = '';

  private button(parent: HTMLElement, icon: string, label: string): HTMLElement {
    const el = parent.createEl('button', { cls: 'document-search-button clickable-icon', attr: { type: 'button', 'aria-label': label } });
    setIcon(el, icon);
    return el;
  }

  get opened(): boolean {
    return this.isOpen;
  }

  /** Number of hits and the 0-based index of the current one (-1 for none). */
  get state(): { count: number; current: number } {
    return { count: this.hits.length, current: this.current };
  }

  open(): void {
    if (!this.isOpen) {
      this.isOpen = true;
      this.host.containerEl.prepend(this.containerEl);
      this.host.scrollEl.addEventListener('scroll', this.onScroll, { passive: true });
    }
    // Inside the event that asked for it: a phone raises its keyboard only then.
    this.inputEl.focus();
    this.inputEl.select();
    if (this.inputEl.value !== '') this.search(true);
    else this.render();
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    window.clearTimeout(this.typingTimer);
    this.host.scrollEl.removeEventListener('scroll', this.onScroll);
    const hadFocus = this.containerEl.contains(this.containerEl.ownerDocument.activeElement);
    this.containerEl.remove();
    this.hits = [];
    this.current = -1;
    this.unpaint();
    if (hadFocus) this.host.scrollEl.focus({ preventScroll: true });
  }

  /**
   * The view rendered its content again (the note changed here or on another device): the hits
   * are looked up afresh, because the old ones point into blocks that were replaced. Nothing is
   * scrolled or revealed; the reader did not ask to go anywhere.
   */
  refresh(): void {
    if (!this.isOpen) return;
    if (this.searched === '' && this.hits.length === 0) return;
    this.retried = null;
    this.search(true, false);
  }

  /**
   * Searches for the field's text. `keep`: stay on the current hit when it still exists.
   * `reveal`: bring the current hit into view.
   */
  search(keep: boolean, reveal: boolean = true): void {
    const query = this.inputEl.value;
    this.searched = query;
    const needle = foldText(query);
    this.sections = this.host.sections();
    this.texts = [];
    this.hits = [];
    if (needle !== '') {
      this.sections.forEach((section, index) => {
        const text = collect(section.el);
        this.texts[index] = null;
        let at = text.folded.indexOf(needle);
        if (at === -1) return;
        this.texts[index] = text;
        for (; at !== -1; at = text.folded.indexOf(needle, at + needle.length)) this.hits.push({ section: index, start: at, end: at + needle.length });
      });
    }
    const previous = keep ? this.current : -1;
    this.current = this.hits.length === 0 ? -1 : previous >= 0 && previous < this.hits.length ? previous : this.firstInView();
    this.render();
    if (this.current !== -1 && reveal) this.show(this.current);
    else this.paint();
    // Blocks still being rendered are searched once they are there; once per query, so a block
    // that stays empty cannot keep this going.
    if (needle !== '' && this.retried !== query && this.sections.some((section) => section.el.childNodes.length === 0)) {
      this.retried = query;
      void this.host.whenRendered().then(() => {
        if (this.isOpen && this.inputEl.value === query) this.search(true, reveal);
      });
    }
  }

  /** The query that was already searched a second time after the view finished rendering. */
  private retried: string | null = null;

  /** The first hit at or below the top of the viewport, so searching does not jump back to the start. */
  private firstInView(): number {
    const scrollEl = this.host.scrollEl;
    const top = scrollEl.getBoundingClientRect().top;
    for (let index = 0; index < this.hits.length; index++) {
      const el = (this.sections[(this.hits[index] as Hit).section] as S).el;
      if (!el.isConnected) continue;
      if (el.getBoundingClientRect().bottom > top) return index;
    }
    return 0;
  }

  step(direction: 1 | -1): void {
    if (this.searched !== this.inputEl.value) {
      this.search(false);
      return;
    }
    const count = this.hits.length;
    if (count === 0) return;
    this.current = (this.current + direction + count) % count;
    this.render();
    this.show(this.current);
  }

  private render(): void {
    const count = this.hits.length;
    const empty = this.inputEl.value === '';
    this.countEl.setText(empty ? '' : count === 0 ? t('find.none') : t('find.count', { current: this.current + 1, count }));
    this.containerEl.toggleClass('mod-no-match', !empty && count === 0);
  }

  private rangeOf(hit: Hit): Range | null {
    const text = this.texts[hit.section];
    const section = this.sections[hit.section];
    if (!text || !section || !section.el.isConnected) return null;
    const from = locate(text, hit.start, false);
    const to = locate(text, hit.end, true);
    if (!from || !to || !from.node.isConnected || !to.node.isConnected) return null;
    try {
      const range = section.el.ownerDocument.createRange();
      range.setStart(from.node, Math.min(from.offset, from.node.length));
      range.setEnd(to.node, Math.min(to.offset, to.node.length));
      return range;
    } catch {
      return null;
    }
  }

  /** Brings a hit into view: its block first, then the hit itself once the block is in the document. */
  private show(index: number): void {
    const hit = this.hits[index];
    const section = hit ? this.sections[hit.section] : undefined;
    if (!hit || !section) return;
    const place = (attempt: number): void => {
      if (!this.isOpen || this.hits[index] !== hit) return;
      const range = this.rangeOf(hit);
      if (!range) {
        // The view attaches a block a frame or two after it was asked to.
        if (attempt < 6) requestAnimationFrame(() => place(attempt + 1));
        return;
      }
      this.scrollTo(range);
      this.paint();
    };
    if (!section.el.isConnected || section.el.offsetParent === null) {
      this.host.reveal(section);
      requestAnimationFrame(() => place(0));
    } else {
      place(0);
    }
  }

  private scrollTo(range: Range): void {
    const scrollEl = this.host.scrollEl;
    const rect = range.getBoundingClientRect();
    const view = scrollEl.getBoundingClientRect();
    if (rect.height === 0 && rect.width === 0) return;
    const win = scrollEl.ownerDocument.defaultView ?? window;
    // What the bar at the top and an on-screen keyboard at the bottom leave of the scroller.
    const barBottom = Math.max(view.top, this.containerEl.getBoundingClientRect().bottom);
    const visibleBottom = Math.min(view.bottom, win.visualViewport ? win.visualViewport.offsetTop + win.visualViewport.height : win.innerHeight);
    const margin = 24;
    if (rect.top >= barBottom + margin && rect.bottom <= visibleBottom - margin) return;
    const target = barBottom + Math.max(margin, (visibleBottom - barBottom) * TARGET_SHARE);
    scrollEl.scrollTop += rect.top - target;
  }

  private schedulePaint(): void {
    if (this.paintHandle !== 0) return;
    this.paintHandle = requestAnimationFrame(() => {
      this.paintHandle = 0;
      if (this.isOpen) this.paint();
    });
  }

  /** Paints the hits of the blocks that are in the document; called again when the view scrolls. */
  private paint(): void {
    const win = this.host.scrollEl.ownerDocument.defaultView ?? window;
    const api = registry(win);
    const currentHit = this.hits[this.current];
    const currentRange = currentHit ? this.rangeOf(currentHit) : null;
    if (!api) {
      // Without the highlight API the block of the current hit flashes instead.
      if (currentHit && currentRange) this.flash((this.sections[currentHit.section] as S).el);
      return;
    }
    painter = this;
    const ranges: Range[] = [];
    for (const hit of this.hits) {
      if (ranges.length >= MAX_PAINTED) break;
      if (hit === currentHit) continue;
      const range = this.rangeOf(hit);
      if (range) ranges.push(range);
    }
    if (ranges.length > 0) api.highlights.set(HIGHLIGHT_ALL, new api.Highlight(...ranges));
    else api.highlights.delete(HIGHLIGHT_ALL);
    if (currentRange) api.highlights.set(HIGHLIGHT_CURRENT, new api.Highlight(currentRange));
    else api.highlights.delete(HIGHLIGHT_CURRENT);
  }

  private flashed: HTMLElement | null = null;

  private flash(el: HTMLElement): void {
    if (this.flashed === el) return;
    this.flashed?.removeClass('is-flashing');
    this.flashed = el;
    el.addClass('is-flashing');
  }

  private unpaint(): void {
    this.flashed?.removeClass('is-flashing');
    this.flashed = null;
    if (this.paintHandle !== 0) cancelAnimationFrame(this.paintHandle);
    this.paintHandle = 0;
    if (painter !== this) return;
    painter = null;
    const api = registry(this.host.scrollEl.ownerDocument.defaultView ?? window);
    api?.highlights.delete(HIGHLIGHT_ALL);
    api?.highlights.delete(HIGHLIGHT_CURRENT);
  }
}
