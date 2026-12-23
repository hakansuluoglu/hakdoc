// The result tree (design/compat/dom-and-css.md §4.2): one group per file, the hits with their
// context below it. Used by the search view and by `query` code blocks.
import type { App, TFile } from 'obsidian';
import { Keymap, MarkdownView, setIcon } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import type { SearchEntry, SearchRun } from './engine';
import type { Range } from './match';
import { buildSnippets, growSnippet, lineNumberAt, type Snippet } from './snippets';
import { t } from './strings';

/** Groups built at first and added each time the end of the list comes near. */
const PAGE = 40;
/** Snippets shown per file before "Show N more matches". */
const SNIPPETS_PER_FILE = 30;
/** How close to the end (px) the list has to be scrolled before more is asked for. */
const NEAR_END = 800;

export interface ResultListHost {
  collapseAll(): boolean;
  extraContext(): boolean;
  /** Called after the list changed what it shows (the header count follows). */
  onChange?(): void;
}

interface Group {
  entry: SearchEntry;
  el: HTMLElement;
  matchesEl: HTMLElement;
  snippets: Snippet[];
  shown: number;
}

/** Opens `file` in the leaf the event asks for and, for a note, shows the hits. */
export async function openResult(app: App, file: TFile, text: string | null, ranges: Range[] | null, evt: MouseEvent | KeyboardEvent | null): Promise<void> {
  const leaf = app.workspace.getLeaf(Keymap.isModEvent(evt));
  await leaf.openFile(file, { active: true });
  const first = ranges?.[0];
  const view = leaf.view;
  if (!first || text === null || !(view instanceof MarkdownView)) return;
  // The editor flashes the exact ranges; the reading view can only go to the line.
  if (view.getMode() === 'preview') view.setEphemeralState({ line: lineNumberAt(text, first[0]) });
  else view.setEphemeralState({ match: { content: text, matches: ranges } });
}

export class SearchResultList {
  readonly containerEl: HTMLElement;
  readonly childrenEl: HTMLElement;
  /** The run on screen. */
  run: SearchRun | null = null;

  private readonly app: App;
  private readonly host: ResultListHost;
  /** A newer run that replaces the one on screen as soon as its first results are complete. */
  private next: { run: SearchRun; keepScroll: boolean } | null = null;
  private groups: Group[] = [];
  private window = PAGE;
  private footerEl: HTMLElement | null = null;
  /** Files the user folded or unfolded by hand, against the "collapse results" switch. */
  private readonly folded = new Map<string, boolean>();

  constructor(app: App, containerEl: HTMLElement, host: ResultListHost) {
    this.app = app;
    this.host = host;
    this.containerEl = containerEl;
    this.childrenEl = containerEl.createDiv('search-results-children');
    this.childrenEl.createDiv();
    containerEl.addEventListener('scroll', () => this.growIfNearEnd(), { passive: true });
    containerEl.addEventListener('click', (evt) => this.onClick(evt));
    containerEl.addEventListener('auxclick', (evt) => {
      if (evt.button === 1) this.onClick(evt);
    });
    containerEl.addEventListener('keydown', (evt) => this.onKeydown(evt));
    containerEl.addEventListener('dragstart', (evt) => this.onDragStart(evt));
  }

  /**
   * Shows `run`. What is on screen stays until the new run has its first results, so typing never
   * flashes an empty list. `keepScroll`: the same query again (a file changed), the position stays.
   */
  show(run: SearchRun | null, keepScroll: boolean = false): void {
    this.next?.run.cancel();
    this.next = null;
    if (!run) {
      this.run?.cancel();
      this.run = null;
      this.clear();
      this.host.onChange?.();
      return;
    }
    if (!keepScroll) {
      this.window = PAGE;
      this.folded.clear();
    }
    this.next = { run, keepScroll };
    run.setWindow(this.window);
    this.update();
  }

  /** Call when a run reported progress. */
  update(): void {
    if (this.next && this.next.run.windowReady(this.window)) {
      const { run, keepScroll } = this.next;
      this.next = null;
      this.run?.cancel();
      this.run = run;
      const scrollTop = keepScroll ? this.containerEl.scrollTop : 0;
      this.clear();
      this.append();
      this.containerEl.scrollTop = scrollTop;
    } else if (this.run && !this.next) {
      this.append();
    }
    this.host.onChange?.();
    this.growIfNearEnd();
  }

  /** The run the header should describe: the newest one that has an answer. */
  get current(): SearchRun | null {
    return this.run;
  }

  /** Whether a newer run is still preparing its first results. */
  get pending(): boolean {
    return this.next !== null;
  }

  /** Rebuilds every group: the context or collapse switches changed. */
  rerender(): void {
    if (!this.run) return;
    const scrollTop = this.containerEl.scrollTop;
    this.folded.clear();
    this.clear();
    this.append();
    this.containerEl.scrollTop = scrollTop;
  }

  destroy(): void {
    this.next?.run.cancel();
    this.run?.cancel();
    this.next = null;
    this.run = null;
  }

  // --- Building --------------------------------------------------------------------------------

  private clear(): void {
    this.groups = [];
    this.footerEl = null;
    this.childrenEl.empty();
    this.childrenEl.createDiv();
    this.containerEl.querySelector(':scope > .search-empty-state')?.remove();
  }

  private append(): void {
    const run = this.run;
    if (!run) return;
    const ready = run.ready(this.window);
    if (ready.length > this.groups.length) {
      const fragment = createFragment();
      for (let i = this.groups.length; i < ready.length; i++) {
        const group = this.buildGroup(ready[i] as SearchEntry);
        this.groups.push(group);
        fragment.appendChild(group.el);
      }
      this.footerEl?.remove();
      this.footerEl = null;
      this.childrenEl.appendChild(fragment);
    }
    const more = run.resultCount > this.groups.length || run.busy;
    if (more && run.resultCount > 0) {
      if (!this.footerEl) this.footerEl = this.childrenEl.createDiv({ cls: 'search-results-loading', text: t('loadingMore') });
    } else {
      this.footerEl?.remove();
      this.footerEl = null;
    }
    const emptyEl = this.containerEl.querySelector(':scope > .search-empty-state');
    const empty = run.started && !run.busy && run.resultCount === 0 && run.node !== null;
    if (empty && !emptyEl) this.containerEl.createDiv({ cls: 'search-empty-state', text: t('noMatches') });
    else if (!empty) emptyEl?.remove();
  }

  private growIfNearEnd(): void {
    const run = this.run;
    if (!run || this.next) return;
    if (this.groups.length < this.window) return;
    if (run.resultCount <= this.groups.length) return;
    const el = this.containerEl;
    // A list that does not scroll (not laid out, or shorter than its box) is at its end too.
    if (el.scrollHeight - el.scrollTop - el.clientHeight > NEAR_END) return;
    if (el.clientHeight === 0) return;
    this.window += PAGE;
    run.setWindow(this.window);
  }

  private isCollapsed(path: string): boolean {
    return this.folded.get(path) ?? this.host.collapseAll();
  }

  private buildGroup(entry: SearchEntry): Group {
    const { file } = entry;
    const text = entry.text ?? '';
    const ranges = entry.match?.content ?? [];
    const snippets = buildSnippets(text, ranges, this.host.extraContext());
    const collapsed = this.isCollapsed(file.path);

    const el = createDiv({ cls: 'tree-item search-result' });
    el.toggleClass('is-collapsed', collapsed);
    el.dataset.path = file.path;
    const titleEl = el.createDiv({
      cls: 'tree-item-self search-result-file-title is-clickable',
      attr: { draggable: 'true', tabindex: '0', role: 'button', 'aria-label': file.path },
    });
    const iconEl = titleEl.createDiv({ cls: 'tree-item-icon collapse-icon', attr: { 'aria-label': t('toggleFile'), role: 'button', 'aria-expanded': String(!collapsed) } });
    iconEl.toggleClass('is-collapsed', collapsed);
    setIcon(iconEl, 'right-triangle');
    const innerEl = titleEl.createDiv({ cls: 'tree-item-inner', attr: { dir: 'auto' } });
    // Notes go by their name alone; any other file needs its extension to be told apart.
    const shownName = file.extension === 'md' ? file.basename : file.name;
    renderHighlighted(innerEl, file.name, 0, shownName.length, entry.match?.name ?? []);
    if (ranges.length > 0) {
      titleEl.createDiv('tree-item-flair-outer').createSpan({
        cls: 'tree-item-flair',
        text: String(ranges.length),
        attr: { 'aria-label': t('matchesInFile', { count: ranges.length }) },
      });
    }

    const matchesEl = el.createDiv('search-result-file-matches');
    matchesEl.createDiv();
    const group: Group = { entry, el, matchesEl, snippets, shown: 0 };
    if (snippets.length === 0) matchesEl.hide();
    this.fillSnippets(group, SNIPPETS_PER_FILE);
    return group;
  }

  private fillSnippets(group: Group, upTo: number): void {
    group.matchesEl.querySelector(':scope > .search-result-more')?.remove();
    const text = group.entry.text ?? '';
    const end = Math.min(upTo, group.snippets.length);
    for (let i = group.shown; i < end; i++) {
      const matchEl = group.matchesEl.createDiv({ cls: 'search-result-file-match tappable', attr: { tabindex: '0', role: 'button' } });
      matchEl.dataset.index = String(i);
      this.fillSnippet(matchEl, text, group.snippets[i] as Snippet);
    }
    group.shown = end;
    const rest = group.snippets.length - group.shown;
    if (rest > 0) {
      group.matchesEl.createDiv({
        cls: 'search-result-file-match search-result-more tappable',
        text: t('moreInFile', { count: rest }),
        attr: { tabindex: '0', role: 'button' },
      });
    }
  }

  private fillSnippet(matchEl: HTMLElement, text: string, snippet: Snippet): void {
    matchEl.empty();
    if (snippet.cutStart) matchEl.createSpan({ cls: 'search-result-ellipsis', text: '…' });
    renderHighlighted(matchEl, text, snippet.start, snippet.end, snippet.matches);
    if (snippet.cutEnd) matchEl.createSpan({ cls: 'search-result-ellipsis', text: '…' });
    if (snippet.cutStart || snippet.start > 0) {
      const upEl = matchEl.createDiv({ cls: 'search-result-hover-button mod-top', attr: { 'aria-label': t('expandUp'), role: 'button' } });
      setIcon(upEl, 'lucide-chevron-up');
    }
    if (snippet.cutEnd || snippet.end < text.length) {
      const downEl = matchEl.createDiv({ cls: 'search-result-hover-button mod-bottom', attr: { 'aria-label': t('expandDown'), role: 'button' } });
      setIcon(downEl, 'lucide-chevron-down');
    }
  }

  // --- Interaction -----------------------------------------------------------------------------

  private groupOf(target: Element): Group | null {
    const el = target.closest<HTMLElement>('.tree-item.search-result');
    return el ? (this.groups.find((group) => group.el === el) ?? null) : null;
  }

  private toggle(group: Group): void {
    const collapsed = !group.el.hasClass('is-collapsed');
    this.folded.set(group.entry.file.path, collapsed);
    group.el.toggleClass('is-collapsed', collapsed);
    const iconEl = group.el.querySelector('.collapse-icon');
    iconEl?.toggleClass('is-collapsed', collapsed);
    iconEl?.setAttribute('aria-expanded', String(!collapsed));
  }

  private onClick(evt: MouseEvent): void {
    const target = evt.target instanceof Element ? evt.target : null;
    const group = target ? this.groupOf(target) : null;
    if (!target || !group) return;
    const text = group.entry.text;

    if (target.closest('.collapse-icon')) {
      evt.preventDefault();
      this.toggle(group);
      return;
    }
    if (target.closest('.search-result-file-title')) {
      const ranges = group.entry.match?.content ?? [];
      void openResult(this.app, group.entry.file, text, ranges.length > 0 ? [ranges[0] as Range] : null, evt);
      return;
    }
    const moreEl = target.closest('.search-result-more');
    if (moreEl) {
      this.fillSnippets(group, group.snippets.length);
      return;
    }
    const matchEl = target.closest<HTMLElement>('.search-result-file-match');
    if (!matchEl) return;
    const snippet = group.snippets[Number(matchEl.dataset.index)];
    if (!snippet || text === null) return;
    const growEl = target.closest('.search-result-hover-button');
    if (growEl) {
      evt.preventDefault();
      if (growSnippet(text, snippet, growEl.hasClass('mod-top') ? -1 : 1)) this.fillSnippet(matchEl, text, snippet);
      return;
    }
    // A press on one of several hits goes to that one; anywhere else to the first.
    const hitEl = target.closest<HTMLElement>('.search-result-file-matched-text');
    const hit = hitEl ? snippet.matches[Number(hitEl.dataset.hit)] : undefined;
    const ranges = hit ? [hit, ...snippet.matches.filter((other) => other !== hit)] : snippet.matches;
    void openResult(this.app, group.entry.file, text, ranges, evt);
  }

  private onKeydown(evt: KeyboardEvent): void {
    if (evt.isComposing || !(evt.target instanceof HTMLElement)) return;
    const target = evt.target;
    if (!target.matches('.search-result-file-title, .search-result-file-match')) return;
    if (evt.key === 'Enter' || evt.key === ' ') {
      evt.preventDefault();
      target.click();
      return;
    }
    const group = this.groupOf(target);
    if (group && target.matches('.search-result-file-title') && (evt.key === 'ArrowLeft' || evt.key === 'ArrowRight')) {
      // Left folds, right unfolds; the reading direction flips the keys.
      const fold = (evt.key === 'ArrowLeft') !== (getComputedStyle(target).direction === 'rtl');
      if (fold !== group.el.hasClass('is-collapsed')) this.toggle(group);
      evt.preventDefault();
      return;
    }
    if (evt.key === 'ArrowDown' || evt.key === 'ArrowUp') {
      const stops = Array.from(this.containerEl.querySelectorAll<HTMLElement>('.search-result-file-title, .tree-item:not(.is-collapsed) > .search-result-file-matches > .search-result-file-match'));
      const next = stops[stops.indexOf(target) + (evt.key === 'ArrowDown' ? 1 : -1)];
      if (next) {
        evt.preventDefault();
        next.focus();
      }
    }
  }

  private onDragStart(evt: DragEvent): void {
    const target = evt.target instanceof Element ? evt.target.closest('.search-result-file-title') : null;
    const group = target ? this.groupOf(target) : null;
    if (!group) return;
    const dragManager = asInternal(this.app).dragManager;
    dragManager?.onDragStart?.(evt, dragManager.dragLink(evt, group.entry.file.path));
  }
}

/** Appends `text[start, end)` to `el`, each hit in `span.search-result-file-matched-text`. */
function renderHighlighted(el: HTMLElement, text: string, start: number, end: number, ranges: Range[]): void {
  let at = start;
  ranges.forEach(([rawStart, rawEnd], index) => {
    const from = Math.max(rawStart, at);
    const to = Math.min(rawEnd, end);
    if (to <= from) return;
    if (from > at) el.createSpan({ text: text.slice(at, from) });
    el.createSpan({ cls: 'search-result-file-matched-text', text: text.slice(from, to) }).dataset.hit = String(index);
    at = to;
  });
  if (end > at) el.createSpan({ text: text.slice(at, end) });
}
