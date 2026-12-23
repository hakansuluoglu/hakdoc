// A list of notes with the hits inside each: the search-result tree that the backlinks and the
// outgoing-links panes share (design/compat/dom-and-css.md §4.2, §4.3). The hits of a note are
// read only when its row comes near the viewport, so a note with hundreds of backlinks does not
// fetch hundreds of files up front.
import type * as O from 'obsidian';
import { Component, Keymap, setIcon, setTooltip } from '@obsidian';
import { renderInline } from './inline';
import { asButton, createCollapseIcon } from './tree';

export interface ResultMatch {
  text: string;
  highlights: Array<[number, number]>;
  /** 0-based line to jump to. */
  line: number;
  /** A button at the end of the row (the "link" button of an unlinked mention). */
  action?: { label: string; icon: string; run(): void | Promise<void> };
}

export interface ResultEntry {
  file: O.TFile;
  /** Number shown in the badge. */
  count: number;
  /** Reads the note and returns its hits; called at most once per render while the row is unfolded. */
  load(): Promise<ResultMatch[]>;
}

export interface ResultTreeOptions {
  app: O.App;
  /** Hover source id used for the `hover-link` event of the file rows. */
  hoverSource: string;
  hoverParent: O.HoverParent;
  /** Text for a list without entries. */
  emptyText: string;
  loadingText: string;
  openNote(file: O.TFile, line: number | null, evt: MouseEvent | KeyboardEvent): void;
}

interface Row {
  entry: ResultEntry;
  el: HTMLElement;
  matchesEl: HTMLElement;
  loaded: boolean;
  loading: boolean;
}

export class ResultTree extends Component {
  /** `.search-result-container`. */
  containerEl: HTMLElement;
  /** `.search-results-children`. */
  childrenEl: HTMLElement;
  emptyEl: HTMLElement;
  private rows: Row[] = [];
  /** Folded notes by path; survives a re-render. */
  private collapsed = new Map<string, boolean>();
  private collapseAll = false;
  private observer: IntersectionObserver | null = null;
  private rowByEl = new WeakMap<Element, Row>();
  private generation = 0;

  constructor(
    parent: HTMLElement,
    private options: ResultTreeOptions,
  ) {
    super();
    this.containerEl = parent.createDiv({ cls: 'search-result-container' });
    this.childrenEl = this.containerEl.createDiv({ cls: 'search-results-children' });
    this.emptyEl = this.containerEl.createDiv({ cls: 'search-empty-state' });
    this.emptyEl.hide();
  }

  onload(): void {
    this.registerDomEvent(this.childrenEl, 'click', (evt) => this.onClick(evt));
    this.registerDomEvent(this.childrenEl, 'auxclick', (evt) => {
      if (evt.button === 1) this.onClick(evt);
    });
    this.registerDomEvent(this.childrenEl, 'mouseover', (evt) => this.onHover(evt));
    this.registerDomEvent(this.childrenEl, 'dragstart', (evt) => this.onDragStart(evt));
    this.register(() => this.observer?.disconnect());
  }

  /** Folds or unfolds every note; later entries start in that state too. */
  setCollapseAll(collapsed: boolean): void {
    this.collapseAll = collapsed;
    this.collapsed.clear();
    for (const row of this.rows) this.setRowCollapsed(row, collapsed);
  }

  /** Shows `message` instead of the list (a search in progress, a failure); `null` shows the list. */
  setStatus(message: string | null): void {
    this.emptyEl.setText(message ?? (this.rows.length === 0 ? this.options.emptyText : ''));
    this.emptyEl.toggle(message !== null || this.rows.length === 0);
    this.childrenEl.toggle(message === null);
  }

  setEntries(entries: ResultEntry[]): void {
    this.generation++;
    this.observer?.disconnect();
    this.observer = null;
    this.childrenEl.empty();
    this.rows = [];
    // Structure parity with the reference: a sizing element leads the rows.
    const sizer = this.childrenEl.createDiv();
    sizer.style.cssText = 'width: 1px; height: 0.1px; margin-bottom: 0px;';
    for (const entry of entries) this.rows.push(this.createRow(entry));
    this.setStatus(null);
    this.observeRows();
  }

  get isEmpty(): boolean {
    return this.rows.length === 0;
  }

  private createRow(entry: ResultEntry): Row {
    const { file } = entry;
    const collapsed = this.collapsed.get(file.path) ?? this.collapseAll;
    const el = this.childrenEl.createDiv({ cls: 'tree-item search-result' });
    el.toggleClass('is-collapsed', collapsed);
    el.dataset.path = file.path;
    const titleEl = el.createDiv({
      cls: 'tree-item-self search-result-file-title is-clickable',
      attr: { draggable: 'true', tabindex: '-1', 'aria-expanded': String(!collapsed) },
    });
    createCollapseIcon(titleEl, collapsed);
    const innerEl = titleEl.createDiv({ cls: 'tree-item-inner', text: file.extension === 'md' ? file.basename : file.name, attr: { dir: 'auto' } });
    const folder = file.parent && file.parent.path !== '/' ? file.parent.path : '';
    if (folder) innerEl.setAttribute('title', file.path);
    titleEl.createDiv({ cls: 'tree-item-flair-outer' }).createSpan({ cls: 'tree-item-flair', text: String(entry.count) });
    const matchesEl = el.createDiv({ cls: 'search-result-file-matches' });
    const row: Row = { entry, el, matchesEl, loaded: false, loading: false };
    this.rowByEl.set(el, row);
    return row;
  }

  private observeRows(): void {
    if (typeof IntersectionObserver !== 'function') {
      for (const row of this.rows) void this.loadRow(row);
      return;
    }
    this.observer = new IntersectionObserver(
      (records) => {
        for (const record of records) {
          if (!record.isIntersecting) continue;
          const row = this.rowByEl.get(record.target);
          if (row) void this.loadRow(row);
        }
      },
      { rootMargin: '300px 0px' },
    );
    for (const row of this.rows) this.observer.observe(row.el);
  }

  private async loadRow(row: Row): Promise<void> {
    if (row.loaded || row.loading || row.el.classList.contains('is-collapsed')) return;
    const generation = this.generation;
    row.loading = true;
    let matches: ResultMatch[] = [];
    try {
      matches = await row.entry.load();
    } catch (error) {
      console.error(error);
    }
    row.loading = false;
    if (generation !== this.generation) return;
    row.loaded = true;
    this.observer?.unobserve(row.el);
    this.renderMatches(row, matches);
  }

  private renderMatches(row: Row, matches: ResultMatch[]): void {
    row.matchesEl.empty();
    for (const match of matches) {
      const el = row.matchesEl.createDiv({ cls: 'search-result-file-match tappable', attr: { tabindex: '-1', dir: 'auto' } });
      el.dataset.line = String(match.line);
      renderInline(el, match.text, match.highlights);
      if (match.action) {
        const { action } = match;
        const button = el.createDiv({ cls: 'search-result-file-match-replace-button clickable-icon' });
        asButton(button, action.label);
        setTooltip(button, action.label);
        setIcon(button, action.icon);
        button.addEventListener('click', (evt) => {
          evt.preventDefault();
          evt.stopPropagation();
          void action.run();
        });
      }
    }
  }

  private setRowCollapsed(row: Row, collapsed: boolean): void {
    row.el.toggleClass('is-collapsed', collapsed);
    row.el.querySelector(':scope > .tree-item-self > .collapse-icon')?.classList.toggle('is-collapsed', collapsed);
    row.el.querySelector(':scope > .tree-item-self')?.setAttribute('aria-expanded', String(!collapsed));
    if (!collapsed) void this.loadRow(row);
  }

  private rowOf(target: EventTarget | null): Row | null {
    if (!(target instanceof Element)) return null;
    const el = target.closest('.tree-item.search-result');
    return el ? (this.rowByEl.get(el) ?? null) : null;
  }

  private onClick(evt: MouseEvent): void {
    const row = this.rowOf(evt.target);
    if (!row || !(evt.target instanceof Element)) return;
    if (evt.target.closest('.collapse-icon')) {
      evt.preventDefault();
      const collapsed = !row.el.classList.contains('is-collapsed');
      this.collapsed.set(row.entry.file.path, collapsed);
      this.setRowCollapsed(row, collapsed);
      return;
    }
    const match = evt.target.closest<HTMLElement>('.search-result-file-match');
    if (match) {
      this.options.openNote(row.entry.file, Number(match.dataset.line ?? 0), evt);
      return;
    }
    if (evt.target.closest('.search-result-file-title')) this.options.openNote(row.entry.file, null, evt);
  }

  private onHover(evt: MouseEvent): void {
    const row = this.rowOf(evt.target);
    const title = evt.target instanceof Element ? evt.target.closest<HTMLElement>('.search-result-file-title') : null;
    if (!row || !title) return;
    if (evt.relatedTarget instanceof Node && title.contains(evt.relatedTarget)) return;
    this.options.app.workspace.trigger('hover-link', {
      event: evt,
      source: this.options.hoverSource,
      hoverParent: this.options.hoverParent,
      targetEl: title,
      linktext: row.entry.file.path,
      sourcePath: '',
    });
  }

  private onDragStart(evt: DragEvent): void {
    const row = this.rowOf(evt.target);
    if (!row) return;
    const { app } = this.options;
    const manager = (app as O.App & { dragManager?: { dragLink(evt: DragEvent, linktext: string): unknown; onDragStart(evt: DragEvent, draggable: unknown): void } }).dragManager;
    if (!manager) return;
    try {
      manager.onDragStart(evt, manager.dragLink(evt, app.metadataCache.fileToLinktext(row.entry.file, '')));
    } catch (error) {
      console.error(error);
    }
  }
}

/** Where a note opens for a click: a new tab with the modifier or the middle button, else the main area's current tab. */
export function openNoteFromPane(app: O.App, file: O.TFile, line: number | null, evt: MouseEvent | KeyboardEvent): void {
  const newLeaf = evt instanceof MouseEvent && evt.button === 1 ? 'tab' : Keymap.isModEvent(evt);
  const leaf = app.workspace.getLeaf(newLeaf);
  void leaf.openFile(file, line === null ? { active: true } : { active: true, eState: { line } });
}
