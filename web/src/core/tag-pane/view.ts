// The tag pane (design/compat/dom-and-css.md §4.4). It has no view header and no view content:
// the toolbar and the tree container are direct children of the leaf content.
import type * as O from 'obsidian';
import { Keymap, Notice, View, debounce, getAllTags } from '@obsidian';
import { NavHeader } from '../backlink/kit/nav-header';
import { showChoiceMenu } from '../backlink/kit/sort';
import { createTreeItem, enableTreeKeyboard, refreshTreeTabStop, setTreeItemCollapsed, type TreeItem } from '../backlink/kit/tree';
import { TAG_SORT_ORDERS, buildTagList, buildTagTree, countTags, filterTags, tagSignature, type TagNode, type TagSortOrder } from './model';
import { STRINGS } from './strings';

export const TAG_VIEW_TYPE = 'tag';

interface TagState {
  sortOrder: TagSortOrder;
  useHierarchy: boolean;
  showSearch: boolean;
  searchQuery: string;
}

interface SearchPlugin {
  openGlobalSearch?(query: string): void;
  getGlobalSearchQuery?(): string;
}

export class TagView extends View {
  private nav: NavHeader;
  private scrollEl: HTMLElement;
  private treeEl: HTMLElement;
  private emptyEl: HTMLElement;
  private nestedButtonEl: HTMLElement;
  private collapseButtonEl: HTMLElement;
  private searchButtonEl: HTMLElement;
  private state: TagState = { sortOrder: 'frequency', useHierarchy: true, showSearch: false, searchQuery: '' };
  private collapsed = new Set<string>();
  private items = new Map<string, TreeItem>();
  private parents: string[] = [];
  private signature: string | null = null;
  private requestUpdate = debounce(() => this.update(false), 400, true);

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.icon = 'lucide-tags';
    this.navigation = false;
    this.nav = new NavHeader(this.containerEl);
    const sortButtonEl = this.nav.addButton('lucide-arrow-up-narrow-wide', STRINGS.changeSort, (evt) => {
      showChoiceMenu(
        sortButtonEl,
        evt,
        TAG_SORT_ORDERS.map((value, index) => ({ value, label: STRINGS.sort[value], section: `sort-${index >> 1}` })),
        this.state.sortOrder,
        (sortOrder) => this.setOptions({ sortOrder }),
      );
    });
    sortButtonEl.setAttribute('aria-haspopup', 'menu');
    this.nestedButtonEl = this.nav.addButton('lucide-folder-tree', STRINGS.showNested, () => this.setOptions({ useHierarchy: !this.state.useHierarchy }));
    this.collapseButtonEl = this.nav.addButton('lucide-chevrons-down-up', STRINGS.collapseAll, () => this.toggleCollapseAll());
    this.searchButtonEl = this.nav.addButton('lucide-search', STRINGS.showSearch, () => this.setOptions({ showSearch: !this.state.showSearch }, true));
    this.nav.addSearch(STRINGS.searchPlaceholder, (searchQuery) => this.setOptions({ searchQuery }));
    this.nav.onSearchDismiss = () => {
      this.setOptions({ showSearch: false });
      this.searchButtonEl.focus();
    };
    this.scrollEl = this.containerEl.createDiv({ cls: 'tag-container node-insert-event' });
    this.treeEl = this.scrollEl.createDiv({ attr: { role: 'tree', 'aria-label': STRINGS.name } });
    this.emptyEl = this.scrollEl.createDiv({ cls: 'pane-empty' });
    this.emptyEl.hide();
    this.applyButtons();
  }

  getViewType(): string {
    return TAG_VIEW_TYPE;
  }

  getDisplayText(): string {
    return STRINGS.name;
  }

  getState(): Record<string, unknown> {
    return { ...this.state };
  }

  async setState(state: unknown, result: O.ViewStateResult): Promise<void> {
    if (state && typeof state === 'object') {
      const input = state as Partial<TagState>;
      if (typeof input.sortOrder === 'string' && (TAG_SORT_ORDERS as string[]).includes(input.sortOrder)) this.state.sortOrder = input.sortOrder;
      if (typeof input.useHierarchy === 'boolean') this.state.useHierarchy = input.useHierarchy;
      if (typeof input.showSearch === 'boolean') this.state.showSearch = input.showSearch;
      if (typeof input.searchQuery === 'string') this.state.searchQuery = input.searchQuery;
      this.nav.search?.setValue(this.state.searchQuery);
      this.applyButtons();
      this.update(true);
    }
    await super.setState(state, result);
  }

  protected async onOpen(): Promise<void> {
    const { metadataCache } = this.app;
    this.register(enableTreeKeyboard(this.scrollEl));
    this.registerDomEvent(this.treeEl, 'click', (evt) => this.onClick(evt));
    this.registerEvent(metadataCache.on('changed', () => this.requestUpdate()));
    this.registerEvent(metadataCache.on('deleted', () => this.requestUpdate()));
    this.registerEvent(metadataCache.on('resolved', () => this.requestUpdate()));
    this.register(() => this.requestUpdate.cancel());
    this.update(true);
  }

  private setOptions(change: Partial<TagState>, focusSearch: boolean = false): void {
    this.state = { ...this.state, ...change };
    this.applyButtons(focusSearch);
    this.update(true);
    this.app.workspace.requestSaveLayout();
  }

  private applyButtons(focusSearch: boolean = false): void {
    NavHeader.setPressed(this.nestedButtonEl, this.state.useHierarchy);
    NavHeader.setPressed(this.searchButtonEl, this.state.showSearch);
    this.nav.setSearchVisible(this.state.showSearch, focusSearch && this.state.showSearch);
    this.collapseButtonEl.style.display = this.state.useHierarchy ? '' : 'none';
  }

  // --- Data and rendering ---------------------------------------------------------------------------

  private computeNodes(): TagNode[] {
    const { metadataCache, vault } = this.app;
    const notes: string[][] = [];
    for (const file of vault.getMarkdownFiles()) {
      const cache = metadataCache.getFileCache(file);
      const tags = cache ? getAllTags(cache) : null;
      if (tags && tags.length > 0) notes.push(tags);
    }
    const counts = countTags(notes);
    const nodes = this.state.useHierarchy ? buildTagTree(counts, this.state.sortOrder) : buildTagList(counts, this.state.sortOrder);
    return this.state.showSearch ? filterTags(nodes, this.state.searchQuery) : nodes;
  }

  /** Re-reads the tags; the rows are rebuilt only when what they show changed. */
  private update(force: boolean): void {
    const nodes = this.computeNodes();
    const signature = tagSignature(nodes);
    if (!force && signature === this.signature) return;
    this.signature = signature;
    const scrollTop = this.scrollEl.scrollTop;
    const focused = this.focusedTag();
    this.treeEl.empty();
    this.items.clear();
    this.parents = [];
    const sizer = this.treeEl.createDiv();
    sizer.style.cssText = 'width: 1px; height: 0.1px; margin-bottom: 0px;';
    const filtering = this.state.showSearch && this.state.searchQuery.trim() !== '';
    const build = (parent: HTMLElement, node: TagNode): void => {
      const collapsible = node.children.length > 0;
      const key = node.tag.toLocaleLowerCase();
      if (collapsible) this.parents.push(key);
      const item = createTreeItem(parent, {
        selfCls: 'tag-pane-tag',
        collapsible,
        collapsed: collapsible && !filtering && this.collapsed.has(key),
      });
      item.selfEl.dataset.tag = node.tag;
      item.selfEl.setAttribute('role', 'treeitem');
      item.selfEl.setAttribute('aria-label', STRINGS.notes(node.tag, node.count));
      const textEl = item.innerEl.createDiv({ cls: 'tree-item-inner-text', attr: { dir: 'auto' } });
      // The stylesheet hides the parent path where the nesting already shows it.
      textEl.createSpan({ cls: 'tag-pane-tag-parent', text: node.parent });
      textEl.createSpan({ cls: 'tree-item-inner-text', text: node.name });
      item.selfEl.createDiv({ cls: 'tree-item-flair-outer' }).createSpan({ cls: 'tag-pane-tag-count tree-item-flair', text: String(node.count) });
      this.items.set(key, item);
      if (item.childrenEl) for (const child of node.children) build(item.childrenEl, child);
    };
    for (const node of nodes) build(this.treeEl, node);

    const message = nodes.length > 0 ? '' : filtering ? STRINGS.noMatches : STRINGS.noTags;
    this.emptyEl.setText(message);
    this.emptyEl.toggle(message !== '');
    this.treeEl.toggle(message === '');
    this.updateCollapseButton();
    refreshTreeTabStop(this.scrollEl);
    this.scrollEl.scrollTop = scrollTop;
    if (focused) this.items.get(focused)?.selfEl.focus({ preventScroll: true });
  }

  private focusedTag(): string | null {
    const active = this.containerEl.ownerDocument.activeElement;
    if (!(active instanceof HTMLElement) || !this.treeEl.contains(active)) return null;
    return active.closest<HTMLElement>('.tree-item-self')?.dataset.tag?.toLocaleLowerCase() ?? null;
  }

  // --- Folding --------------------------------------------------------------------------------------

  private allCollapsed(): boolean {
    return this.parents.length > 0 && this.parents.every((key) => this.collapsed.has(key));
  }

  private updateCollapseButton(): void {
    const all = this.allCollapsed();
    NavHeader.relabel(this.collapseButtonEl, all ? 'lucide-chevrons-up-down' : 'lucide-chevrons-down-up', all ? STRINGS.expandAll : STRINGS.collapseAll);
    this.collapseButtonEl.setAttribute('aria-disabled', String(this.parents.length === 0));
  }

  private toggleCollapseAll(): void {
    if (this.allCollapsed()) this.collapsed.clear();
    else for (const key of this.parents) this.collapsed.add(key);
    this.update(true);
  }

  // --- Interaction ----------------------------------------------------------------------------------

  private onClick(evt: MouseEvent): void {
    if (!(evt.target instanceof Element)) return;
    const row = evt.target.closest<HTMLElement>('.tree-item-self');
    const tag = row?.dataset.tag;
    if (!row || tag === undefined) return;
    const key = tag.toLocaleLowerCase();
    if (evt.target.closest('.collapse-icon')) {
      evt.preventDefault();
      const item = this.items.get(key);
      if (!item) return;
      const collapsed = !this.collapsed.has(key);
      if (collapsed) this.collapsed.add(key);
      else this.collapsed.delete(key);
      setTreeItemCollapsed(item, collapsed);
      this.updateCollapseButton();
      return;
    }
    this.openSearch(tag, Keymap.isModifier(evt, 'Mod'));
  }

  /** Searches for the tag; with the modifier it is added to the query that is already there. */
  private openSearch(tag: string, add: boolean): void {
    const plugins = (this.app as O.App & { internalPlugins?: { getEnabledPluginById(id: string): SearchPlugin | null } }).internalPlugins;
    const search = plugins?.getEnabledPluginById('global-search');
    if (!search || typeof search.openGlobalSearch !== 'function') {
      new Notice(STRINGS.searchOff);
      return;
    }
    const term = `tag:#${tag}`;
    const current = add && typeof search.getGlobalSearchQuery === 'function' ? search.getGlobalSearchQuery().trim() : '';
    search.openGlobalSearch(current && !current.split(/\s+/).includes(term) ? `${current} ${term}` : term);
  }
}
