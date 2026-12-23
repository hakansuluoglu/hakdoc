// The body of the backlinks pane and of the "backlinks in document" footer: two foldable sections,
// linked mentions and unlinked mentions, each a result tree (design/compat/dom-and-css.md §4.3).
import type * as O from 'obsidian';
import { Component, TFile, debounce, getIcon, parseFrontMatterAliases } from '@obsidian';
import { editNoteText, readLiveText } from './kit/active-note';
import { groupByLine, lineContext } from './kit/context';
import { excludedRanges, findMentions, mentionNames, type Mention } from './kit/mentions';
import { ResultTree, openNoteFromPane, type ResultEntry, type ResultMatch } from './kit/result-tree';
import { sortByFile, type FileSortOrder } from './kit/sort';
import { asButton } from './kit/tree';
import { STRINGS } from './strings';

export interface BacklinkListState {
  collapseAll: boolean;
  extraContext: boolean;
  sortOrder: FileSortOrder;
  searchQuery: string;
  backlinkCollapsed: boolean;
  unlinkedCollapsed: boolean;
}

export const DEFAULT_LIST_STATE: BacklinkListState = {
  collapseAll: false,
  extraContext: false,
  sortOrder: 'alphabetical',
  searchQuery: '',
  backlinkCollapsed: false,
  unlinkedCollapsed: true,
};

type Reference = O.Reference & { position?: O.Pos; key?: string };

interface BacklinkSource {
  getBacklinksForFile(file: O.TFile): { data: Map<string, Reference[]> };
}

interface SearchApi {
  search(query: string, options?: { caseSensitive?: boolean; limit?: number }): Promise<{ results: Array<{ path: string }>; truncated: boolean }>;
}

interface Section {
  headerEl: HTMLElement;
  countEl: HTMLElement;
  tree: ResultTree;
}

/** Most notes looked at for unlinked mentions when the server cannot narrow the candidates down. */
const SCAN_LIMIT = 1500;
const CANDIDATE_LIMIT = 200;

function matchesQuery(haystack: string, query: string): boolean {
  const text = haystack.toLocaleLowerCase();
  return query
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => text.includes(term));
}

export class BacklinkList extends Component {
  /** `.backlink-pane`. */
  containerEl: HTMLElement;
  state: BacklinkListState = { ...DEFAULT_LIST_STATE };
  file: O.TFile | null = null;
  private linked: Section;
  private unlinked: Section;
  private linkedSignature: string | null = null;
  private unlinkedGeneration = 0;
  /** Unlinked mentions per source path, as last computed for `file`. */
  private mentions: Map<string, Mention[]> | null = null;
  private requestRefresh = debounce(() => this.refreshLinked(), 250, true);
  /** Called when a section is folded or unfolded, so the owner can save its state. */
  onStateChange: (() => void) | null = null;

  constructor(
    private app: O.App,
    parent: HTMLElement,
    private hoverParent: O.HoverParent,
    private hoverSource: string,
  ) {
    super();
    this.containerEl = parent.createDiv({ cls: 'backlink-pane node-insert-event' });
    this.linked = this.createSection(STRINGS.linkedMentions, STRINGS.noBacklinks, () => this.toggleSection('backlinkCollapsed'));
    this.unlinked = this.createSection(STRINGS.unlinkedMentions, STRINGS.noUnlinked, () => this.toggleSection('unlinkedCollapsed'));
    this.applySectionState();
  }

  onload(): void {
    const { metadataCache, vault } = this.app;
    this.registerEvent(metadataCache.on('resolved', () => this.requestRefresh()));
    this.registerEvent(
      vault.on('rename', () => {
        this.linkedSignature = null;
        this.requestRefresh();
      }),
    );
    this.register(() => this.requestRefresh.cancel());
  }

  private createSection(title: string, emptyText: string, toggle: () => void): Section {
    const headerEl = this.containerEl.createDiv({ cls: 'tree-item-self is-clickable', attr: { 'data-tooltip-position': 'left' } });
    asButton(headerEl, title);
    const iconEl = headerEl.createSpan({ cls: 'tree-item-icon collapse-icon' });
    const triangle = getIcon('right-triangle');
    if (triangle) iconEl.appendChild(triangle);
    headerEl.createDiv({ cls: 'tree-item-inner', text: title });
    const countEl = headerEl.createDiv({ cls: 'tree-item-flair-outer' }).createSpan({ cls: 'tree-item-flair' });
    headerEl.addEventListener('click', toggle);
    const tree = this.addChild(
      new ResultTree(this.containerEl, {
        app: this.app,
        hoverSource: this.hoverSource,
        hoverParent: this.hoverParent,
        emptyText,
        loadingText: STRINGS.loading,
        openNote: (file, line, evt) => openNoteFromPane(this.app, file, line, evt),
      }),
    );
    return { headerEl, countEl, tree };
  }

  // --- State ----------------------------------------------------------------------------------------

  setState(state: Partial<BacklinkListState>): void {
    const before = this.state;
    this.state = { ...before, ...state };
    if (this.state.collapseAll !== before.collapseAll) {
      this.linked.tree.setCollapseAll(this.state.collapseAll);
      this.unlinked.tree.setCollapseAll(this.state.collapseAll);
    }
    this.applySectionState();
    if (this.state.extraContext !== before.extraContext || this.state.sortOrder !== before.sortOrder || this.state.searchQuery !== before.searchQuery) {
      this.linkedSignature = null;
      this.refreshLinked();
      this.renderUnlinked();
    }
    if (before.unlinkedCollapsed && !this.state.unlinkedCollapsed) void this.computeUnlinked();
  }

  private toggleSection(key: 'backlinkCollapsed' | 'unlinkedCollapsed'): void {
    this.setState({ [key]: !this.state[key] });
    this.onStateChange?.();
  }

  private applySectionState(): void {
    const apply = (section: Section, collapsed: boolean): void => {
      section.headerEl.toggleClass('is-collapsed', collapsed);
      section.headerEl.setAttribute('aria-expanded', String(!collapsed));
      section.headerEl.querySelector('.collapse-icon')?.classList.toggle('is-collapsed', collapsed);
      section.tree.containerEl.style.display = collapsed ? 'none' : '';
    };
    apply(this.linked, this.state.backlinkCollapsed);
    apply(this.unlinked, this.state.unlinkedCollapsed);
  }

  // --- The note -------------------------------------------------------------------------------------

  setFile(file: O.TFile | null): void {
    if (file === this.file) return;
    this.file = file;
    this.linkedSignature = null;
    this.mentions = null;
    this.unlinkedGeneration++;
    this.unlinked.countEl.setText('');
    this.unlinked.tree.setEntries([]);
    this.refreshLinked();
    if (!this.state.unlinkedCollapsed) void this.computeUnlinked();
  }

  // --- Linked mentions ------------------------------------------------------------------------------

  private backlinks(file: O.TFile): Array<{ source: O.TFile; refs: Reference[] }> {
    const cache = this.app.metadataCache as O.MetadataCache & Partial<BacklinkSource>;
    const out: Array<{ source: O.TFile; refs: Reference[] }> = [];
    if (typeof cache.getBacklinksForFile !== 'function') return out;
    for (const [path, refs] of cache.getBacklinksForFile(file).data) {
      // A note's links to itself are not backlinks.
      if (path === file.path || refs.length === 0) continue;
      const source = this.app.vault.getAbstractFileByPath(path);
      if (source instanceof TFile) out.push({ source, refs });
    }
    return out;
  }

  /** Recomputes the linked mentions; the list is rebuilt only when something about them changed. */
  refreshLinked(): void {
    const file = this.file;
    if (!file) {
      this.linkedSignature = null;
      this.linked.countEl.setText('');
      this.linked.tree.setEntries([]);
      this.linked.tree.setStatus(STRINGS.noFile);
      return;
    }
    const { searchQuery, sortOrder, extraContext } = this.state;
    let sources = this.backlinks(file);
    const total = sources.reduce((sum, item) => sum + item.refs.length, 0);
    if (searchQuery.trim() !== '') {
      sources = sources.filter((item) => matchesQuery(`${item.source.path} ${item.refs.map((ref) => `${ref.original} ${ref.displayText ?? ''}`).join(' ')}`, searchQuery));
    }
    sources = sortByFile(sources, (item) => item.source, sortOrder);
    const signature = [file.path, searchQuery, sortOrder, extraContext, ...sources.map((item) => `${item.source.path}\u0001${item.source.stat.mtime}\u0001${item.refs.length}`)].join('\u0002');
    this.linked.countEl.setText(String(total));
    if (signature === this.linkedSignature) return;
    this.linkedSignature = signature;
    const scrollEl = this.scrollParent();
    const scrollTop = scrollEl?.scrollTop ?? 0;
    this.linked.tree.setEntries(
      sources.map(({ source, refs }): ResultEntry => ({ file: source, count: refs.length, load: () => this.loadLinkedMatches(source, refs, extraContext) })),
    );
    if (this.linked.tree.isEmpty && searchQuery.trim() !== '' && total > 0) this.linked.tree.setStatus(STRINGS.noMatches);
    if (scrollEl) scrollEl.scrollTop = scrollTop;
  }

  private scrollParent(): HTMLElement | null {
    for (let el: HTMLElement | null = this.containerEl; el; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight + 1) return el;
    }
    return null;
  }

  private async loadLinkedMatches(source: O.TFile, refs: Reference[], extra: boolean): Promise<ResultMatch[]> {
    const text = source.extension === 'md' ? await this.app.vault.cachedRead(source) : '';
    const ranges: Array<[number, number]> = [];
    const out: ResultMatch[] = [];
    for (const ref of refs) {
      if (!ref.position) {
        // A link in a property has no place in the body: show the property itself.
        const label = `${ref.key ?? ''}: `;
        out.push({ text: label + ref.original, highlights: [[label.length, label.length + ref.original.length]], line: 0 });
        continue;
      }
      let from = ref.position.start.offset;
      let to = ref.position.end.offset;
      if (text.slice(from, to) !== ref.original) {
        // The index is a moment behind the file: find the link by its text instead.
        const found = text.indexOf(ref.original);
        if (found === -1) continue;
        from = found;
        to = found + ref.original.length;
      }
      ranges.push([from, to]);
    }
    const inBody = groupByLine(text, ranges).map((group): ResultMatch => lineContext(text, group, { extra }));
    return inBody.concat(out);
  }

  // --- Unlinked mentions ----------------------------------------------------------------------------

  private async candidates(names: string[], file: O.TFile): Promise<O.TFile[]> {
    const { vault } = this.app;
    const api = (this.app as O.App & { api?: Partial<SearchApi> }).api;
    const paths = new Set<string>();
    let narrowed = typeof api?.search === 'function';
    if (narrowed) {
      try {
        for (const name of names) {
          const { results } = await (api as SearchApi).search(name, { limit: CANDIDATE_LIMIT });
          for (const result of results) paths.add(result.path);
        }
      } catch {
        narrowed = false;
      }
    }
    const files = narrowed
      ? Array.from(paths, (path) => vault.getAbstractFileByPath(path)).filter((item): item is TFile => item instanceof TFile)
      : (vault.getMarkdownFiles().slice(0, SCAN_LIMIT) as TFile[]);
    return files.filter((candidate) => candidate.extension === 'md' && candidate !== file);
  }

  /** Looks for the note's name and aliases in the other notes. Runs when the section is unfolded. */
  async computeUnlinked(): Promise<void> {
    const file = this.file;
    const generation = ++this.unlinkedGeneration;
    if (!file) return;
    this.unlinked.tree.setEntries([]);
    this.unlinked.tree.setStatus(STRINGS.searching);
    const names = this.namesOf(file);
    const found = new Map<string, Mention[]>();
    try {
      for (const candidate of await this.candidates(names, file)) {
        if (generation !== this.unlinkedGeneration) return;
        const text = await this.app.vault.cachedRead(candidate);
        const mentions = findMentions(text, names, excludedRanges(this.app.metadataCache.getFileCache(candidate)));
        if (mentions.length > 0) found.set(candidate.path, mentions);
      }
    } catch (error) {
      console.error(error);
    }
    if (generation !== this.unlinkedGeneration) return;
    this.mentions = found;
    this.renderUnlinked();
  }

  private namesOf(file: O.TFile): string[] {
    const aliases = parseFrontMatterAliases(this.app.metadataCache.getFileCache(file)?.frontmatter ?? null) ?? [];
    return mentionNames([file.basename, ...aliases]);
  }

  private renderUnlinked(): void {
    const file = this.file;
    const found = this.mentions;
    if (!file || !found) return;
    const { searchQuery, sortOrder, extraContext } = this.state;
    let items: Array<{ source: O.TFile; mentions: Mention[] }> = [];
    let total = 0;
    for (const [path, mentions] of found) {
      const source = this.app.vault.getAbstractFileByPath(path);
      if (!(source instanceof TFile)) continue;
      total += mentions.length;
      items.push({ source, mentions });
    }
    if (searchQuery.trim() !== '') items = items.filter((item) => matchesQuery(item.source.path, searchQuery));
    items = sortByFile(items, (item) => item.source, sortOrder);
    this.unlinked.countEl.setText(String(total));
    this.unlinked.tree.setEntries(
      items.map(({ source, mentions }): ResultEntry => ({ file: source, count: mentions.length, load: () => this.loadUnlinkedMatches(file, source, mentions, extraContext) })),
    );
    if (this.unlinked.tree.isEmpty && total > 0) this.unlinked.tree.setStatus(STRINGS.noMatches);
  }

  private async loadUnlinkedMatches(target: O.TFile, source: O.TFile, mentions: Mention[], extra: boolean): Promise<ResultMatch[]> {
    // The open editor's text when there is one: a mention that was just linked there is not saved yet.
    const text = await readLiveText(this.app, source);
    let valid = mentions.filter((mention) => text.slice(mention.from, mention.to) === mention.text);
    if (valid.length !== mentions.length) valid = findMentions(text, this.namesOf(target));
    return valid.map((mention): ResultMatch => ({
      ...lineContext(text, [[mention.from, mention.to]], { extra }),
      action: { label: STRINGS.linkTooltip, icon: 'lucide-link', run: () => this.linkMention(target, source, mention) },
    }));
  }

  /** Rewrites one mention as a link to the note. */
  private async linkMention(target: O.TFile, source: O.TFile, mention: Mention): Promise<void> {
    const changed = await editNoteText(this.app, source, (text) => {
      // Positions are those of the stored file; an open editor may have moved on.
      let from = mention.from;
      if (text.slice(from, from + mention.text.length) !== mention.text) {
        const names = [mention.text];
        const again = findMentions(text, names).sort((a, b) => Math.abs(a.from - mention.from) - Math.abs(b.from - mention.from))[0];
        if (!again) return null;
        from = again.from;
      }
      const alias = mention.text === target.basename ? undefined : mention.text;
      const link = this.app.fileManager.generateMarkdownLink(target, source.path, undefined, alias);
      return text.slice(0, from) + link + text.slice(from + mention.text.length);
    });
    if (!changed || !this.mentions) return;
    // The row goes at once; the linked mentions follow when the index has caught up with the edit.
    const delta = this.app.fileManager.generateMarkdownLink(target, source.path, undefined, mention.text === target.basename ? undefined : mention.text).length - mention.text.length;
    const rest = (this.mentions.get(source.path) ?? [])
      .filter((other) => other !== mention)
      .map((other) => (other.from > mention.from ? { ...other, from: other.from + delta, to: other.to + delta } : other));
    if (rest.length > 0) this.mentions.set(source.path, rest);
    else this.mentions.delete(source.path);
    this.renderUnlinked();
  }
}
