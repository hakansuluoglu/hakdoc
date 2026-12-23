// The backlinks pane (design/compat/dom-and-css.md §4.3) and the toolbar it shares with the
// "backlinks in document" footer.
import type * as O from 'obsidian';
import { ItemView, TFile } from '@obsidian';
import { NoteFollower } from './kit/active-note';
import { NavHeader } from './kit/nav-header';
import { FILE_SORT_LABELS, FILE_SORT_ORDERS, isFileSortOrder, showChoiceMenu } from './kit/sort';
import { enableTreeKeyboard } from './kit/tree';
import { BacklinkList, DEFAULT_LIST_STATE, type BacklinkListState } from './list';
import { STRINGS } from './strings';

export const BACKLINK_VIEW_TYPE = 'backlink';
export const BACKLINK_HOVER_SOURCE = 'backlink';

export interface BacklinkPaneState extends BacklinkListState {
  showSearch: boolean;
}

/**
 * Toolbar plus list: what the pane shows inside `.view-content` and what the footer of a note
 * shows inside `.embedded-backlinks`.
 */
export class BacklinkPane {
  nav: NavHeader;
  list: BacklinkList;
  state: BacklinkPaneState = { ...DEFAULT_LIST_STATE, showSearch: false };
  private collapseButtonEl: HTMLElement;
  private contextButtonEl: HTMLElement;
  private searchButtonEl: HTMLElement;
  onStateChange: (() => void) | null = null;

  constructor(app: O.App, owner: O.Component, parent: HTMLElement, hoverParent: O.HoverParent) {
    this.nav = new NavHeader(parent);
    this.collapseButtonEl = this.nav.addButton('lucide-list-collapse', STRINGS.collapseResults, () => this.update({ collapseAll: !this.state.collapseAll }));
    this.contextButtonEl = this.nav.addButton('lucide-unfold-vertical', STRINGS.moreContext, () => this.update({ extraContext: !this.state.extraContext }));
    const sortButtonEl = this.nav.addButton('lucide-arrow-up-narrow-wide', STRINGS.changeSort, (evt) => {
      showChoiceMenu(
        sortButtonEl,
        evt,
        FILE_SORT_ORDERS.map((value, index) => ({ value, label: FILE_SORT_LABELS[value], section: `sort-${index >> 1}` })),
        this.state.sortOrder,
        (sortOrder) => this.update({ sortOrder }),
      );
    });
    sortButtonEl.setAttribute('aria-haspopup', 'menu');
    this.searchButtonEl = this.nav.addButton('lucide-search', STRINGS.showSearch, () => this.update({ showSearch: !this.state.showSearch }, true));
    this.nav.addSearch(STRINGS.searchPlaceholder, (searchQuery) => this.update({ searchQuery }));
    this.nav.onSearchDismiss = () => {
      this.update({ showSearch: false });
      this.searchButtonEl.focus();
    };
    this.list = owner.addChild(new BacklinkList(app, parent, hoverParent, BACKLINK_HOVER_SOURCE));
    this.list.onStateChange = () => {
      this.state = { ...this.state, ...this.list.state };
      this.onStateChange?.();
    };
    owner.register(enableTreeKeyboard(this.list.containerEl));
    this.apply(false);
  }

  /** Applies saved state without announcing a change. */
  setState(state: Partial<BacklinkPaneState>): void {
    const next = { ...this.state };
    for (const key of ['collapseAll', 'extraContext', 'showSearch', 'backlinkCollapsed', 'unlinkedCollapsed'] as const) {
      if (typeof state[key] === 'boolean') next[key] = state[key];
    }
    if (isFileSortOrder(state.sortOrder)) next.sortOrder = state.sortOrder;
    if (typeof state.searchQuery === 'string') next.searchQuery = state.searchQuery;
    this.state = next;
    this.nav.search?.setValue(next.searchQuery);
    this.apply(false);
  }

  private update(change: Partial<BacklinkPaneState>, focusSearch: boolean = false): void {
    this.state = { ...this.state, ...change };
    this.apply(focusSearch);
    this.onStateChange?.();
  }

  private apply(focusSearch: boolean): void {
    const { showSearch, searchQuery, ...list } = this.state;
    NavHeader.setPressed(this.collapseButtonEl, this.state.collapseAll);
    NavHeader.setPressed(this.contextButtonEl, this.state.extraContext);
    NavHeader.setPressed(this.searchButtonEl, showSearch);
    this.nav.setSearchVisible(showSearch, focusSearch && showSearch);
    // A hidden filter box filters nothing.
    this.list.setState({ ...list, searchQuery: showSearch ? searchQuery : '' });
  }
}

export class BacklinkView extends ItemView {
  hoverPopover: O.HoverPopover | null = null;
  private pane: BacklinkPane;
  private follower: NoteFollower;
  /** Set when the pane was opened for one note; it then stays on that note. */
  private boundFile: O.TFile | null = null;

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.icon = 'links-coming-in';
    this.navigation = false;
    this.pane = new BacklinkPane(this.app, this, this.contentEl, this);
    this.pane.onStateChange = () => this.app.workspace.requestSaveLayout();
    this.follower = new NoteFollower(this.app, this, {
      onFile: (file) => {
        if (!this.boundFile) this.show(file);
      },
      onRename: () => this.updateHeader(),
    });
    this.registerEvent(
      this.app.vault.on('delete', (file) => {
        if (file === this.boundFile) this.leaf.detach();
      }),
    );
  }

  getViewType(): string {
    return BACKLINK_VIEW_TYPE;
  }

  getDisplayText(): string {
    const file = this.boundFile ?? this.follower.file;
    return file ? STRINGS.titleOf(file.basename) : STRINGS.name;
  }

  getState(): Record<string, unknown> {
    const state: Record<string, unknown> = { ...this.pane.state };
    if (this.boundFile) state.file = this.boundFile.path;
    return state;
  }

  async setState(state: unknown, result: O.ViewStateResult): Promise<void> {
    if (state && typeof state === 'object') {
      const input = state as Partial<BacklinkPaneState> & { file?: unknown };
      this.pane.setState(input);
      if (typeof input.file === 'string') {
        const file = this.app.vault.getAbstractFileByPath(input.file);
        this.boundFile = file instanceof TFile ? file : null;
        if (this.boundFile) this.show(this.boundFile);
      }
    }
    await super.setState(state, result);
  }

  protected async onOpen(): Promise<void> {
    this.follower.start();
  }

  private show(file: O.TFile | null): void {
    this.pane.list.setFile(file);
    this.updateHeader();
  }

  private updateHeader(): void {
    (this.leaf as O.WorkspaceLeaf & { updateHeader?(): void }).updateHeader?.();
  }
}
