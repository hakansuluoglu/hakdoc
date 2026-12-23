import type * as O from 'obsidian';
import { Platform } from '../base/platform';
import { setIcon } from '../icons/icons';
import { asInternal } from '../internal';
import { Menu } from '../ui/menu';
import { EMPTY_VIEW_TYPE, EmptyView } from './empty-view';
import type * as I from './internal';
import { bindItemEl, generateId, WorkspaceItem, type LayoutNode, type WorkspaceMobileDrawer, type WorkspaceTabs } from './items';
import { DeferredView, UnknownView, type SavedViewState } from './placeholder-views';
import { safeNotice } from './protocol-handler';
import { makeClickable } from './ribbon';
import { t } from './strings';
import { FileView, type ItemView, type View } from './views';
import type { Workspace } from './workspace';

const HISTORY_LIMIT = 50;

/** Whether the page is handling a click, tap or key press of the user right now (or just did). */
function hasUserActivation(el: HTMLElement): boolean {
  const activation = (el.ownerDocument.defaultView?.navigator as (Navigator & { userActivation?: { isActive?: boolean } }) | undefined)?.userActivation;
  return activation?.isActive === true;
}

/** One step of a leaf's navigation history. */
export interface LeafHistoryEntry {
  state: SavedViewState;
  eState: unknown;
}

/** Back/forward navigation of one leaf (seams Decision 22). */
export class LeafHistory {
  leaf: WorkspaceLeaf;
  backHistory: LeafHistoryEntry[];
  forwardHistory: LeafHistoryEntry[];

  constructor(leaf: WorkspaceLeaf) {
    this.leaf = leaf;
    this.backHistory = [];
    this.forwardHistory = [];
  }

  canGoBack(): boolean {
    return this.backHistory.length > 0;
  }

  canGoForward(): boolean {
    return this.forwardHistory.length > 0;
  }

  /** Records where the leaf was before a navigation; anything ahead is dropped. */
  push(entry: LeafHistoryEntry): void {
    this.backHistory.push(entry);
    if (this.backHistory.length > HISTORY_LIMIT) this.backHistory.shift();
    this.forwardHistory = [];
  }

  back(): Promise<void> {
    return this.go(-1);
  }

  forward(): Promise<void> {
    return this.go(1);
  }

  async go(delta: number): Promise<void> {
    const from = delta < 0 ? this.backHistory : this.forwardHistory;
    const to = delta < 0 ? this.forwardHistory : this.backHistory;
    let steps = Math.abs(delta);
    let target: LeafHistoryEntry | undefined;
    const leaf = this.leaf;
    while (steps-- > 0 && from.length > 0) {
      const here = leaf.currentHistoryEntry();
      target = from.pop();
      if (here) to.push(here);
    }
    if (!target) return;
    leaf.historyMuted += 1;
    try {
      await leaf.setViewState({ type: target.state.type, state: target.state.state }, target.eState);
    } finally {
      leaf.historyMuted -= 1;
    }
    leaf.updateHeader();
  }
}

export class WorkspaceLeaf extends WorkspaceItem implements O.WorkspaceLeaf, I.WorkspaceLeafInternal {
  parent!: WorkspaceTabs | WorkspaceMobileDrawer;
  view!: O.View;
  hoverPopover: O.HoverPopover | null;
  pinned: boolean;
  /** Linked-tab group id, or `null`. */
  group: string | null;
  /** When the leaf was last made active; orders `getMostRecentLeaf`. */
  activeTime: number;
  history: LeafHistory;
  /** While above zero, view changes are not recorded in the history (restore, rebuild, back/forward). */
  historyMuted: number;
  /** Makes the next `setViewState` build a new view even when the type is unchanged. */
  rebuildNext: boolean;
  tabHeaderEl: HTMLElement;
  tabHeaderInnerEl: HTMLElement;
  tabHeaderInnerIconEl: HTMLElement;
  tabHeaderInnerTitleEl: HTMLElement;
  tabHeaderStatusContainerEl: HTMLElement;
  tabHeaderStatusPinEl: HTMLElement | null;
  tabHeaderStatusLinkEl: HTMLElement | null;
  tabHeaderCloseEl: HTMLElement;
  /** The in-flight load of a deferred view, so that two reveals share one load. */
  deferredLoad: Promise<void> | null;
  /** What the placeholder held, while that load runs: the real view has no state yet. */
  private deferredState: SavedViewState | null = null;
  /** The workspace is building this hidden tab at start-up to learn its name (not a user's action). */
  namingBuild = false;
  /** Counts `setViewState` calls so an older one can tell it was overtaken. */
  viewStateSeq: number;
  /** Set by the first `detach()`; a closed leaf stays closed. */
  detached: boolean;

  constructor(app: O.App, id?: string) {
    super(asInternal(app).workspace as unknown as Workspace, id);
    this.app = app;
    this.type = 'leaf';
    this.hoverPopover = null;
    this.pinned = false;
    this.group = null;
    this.activeTime = 0;
    this.historyMuted = 0;
    this.rebuildNext = false;
    this.deferredLoad = null;
    this.viewStateSeq = 0;
    this.detached = false;
    this.history = new LeafHistory(this);
    this.containerEl.addClass('workspace-leaf');

    this.tabHeaderEl = createDiv({
      cls: ['workspace-tab-header', 'tappable'],
      attr: { draggable: 'true', 'data-tooltip-delay': '300', role: 'tab', tabindex: '0' },
    });
    bindItemEl(this.tabHeaderEl, this);
    this.tabHeaderInnerEl = this.tabHeaderEl.createDiv('workspace-tab-header-inner');
    this.tabHeaderInnerIconEl = this.tabHeaderInnerEl.createDiv('workspace-tab-header-inner-icon');
    this.tabHeaderInnerTitleEl = this.tabHeaderInnerEl.createDiv('workspace-tab-header-inner-title');
    this.tabHeaderStatusContainerEl = this.tabHeaderInnerEl.createDiv('workspace-tab-header-status-container');
    this.tabHeaderStatusPinEl = null;
    this.tabHeaderStatusLinkEl = null;
    this.tabHeaderCloseEl = this.tabHeaderInnerEl.createDiv({ cls: 'workspace-tab-header-inner-close-button', attr: { 'aria-label': t('tab.close') } });
    setIcon(this.tabHeaderCloseEl, 'lucide-x');
    makeClickable(this.tabHeaderCloseEl);

    this.tabHeaderEl.addEventListener('click', (evt) => {
      if (evt.defaultPrevented) return;
      this.workspace.setActiveLeaf(this, { focus: true });
    });
    this.tabHeaderEl.addEventListener('keydown', (evt) => {
      if (evt.target !== this.tabHeaderEl) return;
      if (evt.key === 'Enter' || evt.key === ' ') {
        evt.preventDefault();
        this.workspace.setActiveLeaf(this, { focus: true });
      } else if (evt.key === 'ArrowRight' || evt.key === 'ArrowLeft') {
        // The arrow keys walk the tab row, as in any tab list.
        const next = evt.key === 'ArrowRight' ? this.tabHeaderEl.nextElementSibling : this.tabHeaderEl.previousElementSibling;
        if (next instanceof HTMLElement && next.hasClass('workspace-tab-header')) {
          evt.preventDefault();
          next.focus();
        }
      }
    });
    this.tabHeaderEl.addEventListener('auxclick', (evt) => {
      if (evt.button === 1 && !this.pinned) {
        evt.preventDefault();
        this.detach();
      }
    });
    this.tabHeaderEl.addEventListener('contextmenu', (evt) => {
      evt.preventDefault();
      this.openPaneMenu(evt, 'tab-header');
    });
    this.tabHeaderCloseEl.addEventListener('click', (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      this.detach();
    });

    // Touching or focusing a pane makes it the active one.
    const activate = (): void => {
      const workspace = this.workspace;
      if (workspace && this.parent && workspace.activeLeaf !== this) workspace.setActiveLeaf(this, { focus: false });
    };
    this.containerEl.addEventListener('pointerdown', activate, true);
    // Focus that lands in a pane of a closed sidebar is not the user choosing that pane: a dialog
    // that closes puts the focus back where it was, and by then the pane it was opened from may
    // have been put away (a note opened from a drawer on the phone). The pane on screen stays active.
    this.containerEl.addEventListener('focusin', () => {
      const root = this.getRoot() as unknown as { collapsed?: boolean } | null;
      if (root?.collapsed === true) return;
      activate();
    });

    // A leaf is never without a view: it starts as an empty tab.
    const view = new EmptyView(this);
    this.view = view as unknown as O.View;
    void view.open(this.containerEl).catch((error) => console.error(error));
    this.updateHeader();
  }

  // --- views ------------------------------------------------------------------------------------

  async openFile(file: O.TFile, openState?: O.OpenViewState): Promise<void> {
    const app = asInternal(this.app);
    const view = this.view;
    let type: string | undefined;
    if (view instanceof FileView && !this.isDeferred && view.canAcceptExtension(file.extension)) type = view.getViewType();
    else type = app.viewRegistry.getTypeByExtension(file.extension);
    if (!type) {
      safeNotice(t('notice.no-view', { ext: file.extension }));
      return;
    }
    const workspace = this.workspace;
    // Omitted: follow the preference. A leaf that already has the focus keeps it either way.
    const active = openState?.active ?? (workspace.activeLeaf === this || app.vault.getConfig('focusNewTab') !== false);
    const viewState: O.ViewState = { type, state: { ...(openState?.state ?? {}), file: file.path }, active };
    if (openState?.group) viewState.group = openState.group;
    await this.setViewState(viewState, openState?.eState);
    workspace.recentFileTracker.add(file.path);
  }

  async open(view: O.View): Promise<O.View> {
    const next = view as unknown as View;
    const old = this.view as unknown as View;
    const workspace = this.workspace;
    const keymap = this.app.keymap;
    this.view = view;
    if (old && old !== next) {
      if (workspace?.activeLeaf === this && old.scope) keymap?.popScope(old.scope);
      try {
        await old.close();
      } catch (error) {
        console.error(error);
      }
    }
    // A later `open` overtook this one while the old view was closing.
    if (this.view !== view) return view;
    if (!(next instanceof DeferredView)) next.containerEl.setAttribute('data-type', String(next.getViewType()));
    try {
      await next.open(this.containerEl);
    } catch (error) {
      console.error(error);
    }
    if (this.view === view && workspace?.activeLeaf === this && next.scope) keymap?.pushScope(next.scope);
    this.updateHeader();
    return view;
  }

  getViewState(): O.ViewState {
    const view = this.view;
    const viewState: SavedViewState = { type: view.getViewType(), state: view.getState() };
    if (this.pinned) viewState.pinned = true;
    viewState.icon = this.getIcon();
    viewState.title = this.getDisplayText();
    return viewState;
  }

  /**
   * Puts a view of `viewState.type` into the leaf and hands it the state. Plugins patch this method
   * on the prototype (Kanban swaps the type here), so every path that changes a leaf's view comes
   * through it: `openFile`, layout restore, `loadIfDeferred`, `rebuildView`, registry rebuilds.
   */
  async setViewState(viewState: O.ViewState, eState?: any): Promise<void> {
    const app = asInternal(this.app);
    const workspace = this.workspace;
    if (!viewState || typeof viewState.type !== 'string') return;
    const seq = ++this.viewStateSeq;
    const type = viewState.type;
    const previous = this.currentHistoryEntry();
    const previousType = this.view.getViewType();
    const rebuild = this.rebuildNext;
    this.rebuildNext = false;

    if (viewState.pinned !== undefined) this.setPinned(!!viewState.pinned);
    if (viewState.group) this.setGroupMember(viewState.group);

    let view = this.view;
    const creator = app.viewRegistry?.getViewCreatorByType(type);
    const placeholder = view instanceof DeferredView || view instanceof UnknownView;
    let replaced = false;
    if (rebuild || placeholder || previousType !== type) {
      view = this.createView(type, creator, viewState);
      await this.open(view);
      replaced = true;
      if (seq !== this.viewStateSeq) return;
    }

    const result: O.ViewStateResult = { history: false };
    try {
      await view.setState(viewState.state ?? {}, result);
    } catch (error) {
      console.error(error);
    }
    if (seq !== this.viewStateSeq || this.view !== view) return;
    if (eState !== undefined && eState !== null) {
      try {
        view.setEphemeralState(eState);
      } catch (error) {
        console.error(error);
      }
    }

    // A file view whose file is gone has nothing to show: the tab becomes an empty one.
    if (view instanceof FileView && !view.file && !view.allowNoFile && type !== EMPTY_VIEW_TYPE) {
      this.historyMuted += 1;
      try {
        await this.setViewState({ type: EMPTY_VIEW_TYPE, state: {}, active: viewState.active });
      } finally {
        this.historyMuted -= 1;
      }
      return;
    }

    if (this.historyMuted === 0 && previous && (result.history || (replaced && previousType !== type))) this.history.push(previous);
    this.updateHeader();
    if (viewState.active) {
      // A pane the user has just asked for is shown even when its sidebar is closed: plugins open
      // theirs with `getRightLeaf(false).setViewState({ type, active: true })` and nothing more
      // (Copilot's ribbon button). The same call from start-up code leaves the sidebar as it was.
      const top = this.getRoot() as unknown as Partial<WorkspaceMobileDrawer> | null;
      if (top && top.collapsed === true && typeof top.expand === 'function' && hasUserActivation(this.containerEl)) top.expand();
      workspace.setActiveLeaf(this, { focus: true });
    }
    workspace.onLeafViewChanged(this);
  }

  private createView(type: string, creator: O.ViewCreator | undefined, viewState: SavedViewState): O.View {
    if (creator) {
      try {
        return creator(this);
      } catch (error) {
        // One broken plugin view must not take the layout down: keep the tab and its state.
        console.error(error);
        return new UnknownView(this, viewState) as unknown as O.View;
      }
    }
    if (type === EMPTY_VIEW_TYPE) return new EmptyView(this) as unknown as O.View;
    return new UnknownView(this, viewState) as unknown as O.View;
  }

  get isDeferred(): boolean {
    return this.view instanceof DeferredView;
  }

  /** Makes this leaf a deferred placeholder for a saved view state (layout restore of a hidden tab). */
  setDeferred(viewState: SavedViewState, eState?: unknown): void {
    const old = this.view as unknown as View;
    const view = new DeferredView(this, viewState, eState);
    this.view = view as unknown as O.View;
    if (old) void old.close().catch((error) => console.error(error));
    this.containerEl.appendChild(view.containerEl);
    if (viewState.pinned) this.setPinned(true);
    this.updateHeader();
  }

  loadIfDeferred(): Promise<void> {
    // A load under way comes first: the real view replaces the placeholder at its start, long
    // before its saved state is applied, and a caller must not act on the view in between.
    if (this.deferredLoad) return this.deferredLoad;
    const view: unknown = this.view;
    if (!(view instanceof DeferredView)) return Promise.resolve();
    this.historyMuted += 1;
    // The whole saved state goes along: icon and title are what a placeholder for an unknown type shows.
    const saved = view.viewState;
    const load = this.setViewState(view.viewState, view.eState).finally(() => {
      this.historyMuted -= 1;
      if (this.deferredLoad === load) {
        this.deferredLoad = null;
        this.deferredState = null;
      }
    });
    this.deferredLoad = load;
    this.deferredState = saved;
    return load;
  }

  /** Recreates the view with the same state (Dataview calls it; the workspace does after a registry change). */
  async rebuildView(): Promise<void> {
    if (this.isDeferred) return;
    const viewState = this.getViewState();
    const eState = this.getEphemeralState();
    this.rebuildNext = true;
    this.historyMuted += 1;
    try {
      await this.setViewState(viewState, eState);
    } finally {
      this.historyMuted -= 1;
    }
  }

  getEphemeralState(): any {
    try {
      return this.view.getEphemeralState();
    } catch {
      return {};
    }
  }

  setEphemeralState(state: any): void {
    this.view.setEphemeralState(state);
  }

  /** Called when the leaf becomes the tab on show: builds a deferred view, tells a live one its size. */
  async onShown(): Promise<void> {
    if (this.isDeferred) {
      try {
        await this.loadIfDeferred();
      } catch (error) {
        console.error(error);
      }
    } else {
      this.onResize();
    }
  }

  // --- pinning and groups -----------------------------------------------------------------------

  togglePinned(): void {
    this.setPinned(!this.pinned);
  }

  setPinned(pinned: boolean): void {
    if (this.pinned === pinned) return;
    this.pinned = pinned;
    this.updateStatusIcons();
    this.trigger('pinned-change', pinned);
    this.workspace?.requestSaveLayout();
  }

  setGroupMember(other: O.WorkspaceLeaf): void {
    const target = other as WorkspaceLeaf | null;
    if (!target) {
      this.setGroup(null as unknown as string);
      return;
    }
    if (!target.group) target.setGroup(generateId());
    this.setGroup(target.group as string);
  }

  setGroup(group: string): void {
    const next = group || null;
    if (this.group === next) return;
    this.group = next;
    this.updateStatusIcons();
    this.trigger('group-change', next);
    this.workspace?.requestSaveLayout();
  }

  private updateStatusIcons(): void {
    if (this.pinned && !this.tabHeaderStatusPinEl) {
      this.tabHeaderStatusPinEl = this.tabHeaderStatusContainerEl.createDiv({
        cls: ['workspace-tab-header-status-icon', 'mod-pinned'],
        attr: { 'aria-label': t('tab.pinned') },
      });
      setIcon(this.tabHeaderStatusPinEl, 'lucide-pin');
    } else if (!this.pinned && this.tabHeaderStatusPinEl) {
      this.tabHeaderStatusPinEl.detach();
      this.tabHeaderStatusPinEl = null;
    }
    if (this.group && !this.tabHeaderStatusLinkEl) {
      this.tabHeaderStatusLinkEl = this.tabHeaderStatusContainerEl.createDiv({
        cls: ['workspace-tab-header-status-icon', 'mod-linked'],
        attr: { 'aria-label': t('tab.linked') },
      });
      setIcon(this.tabHeaderStatusLinkEl, 'lucide-link');
    } else if (!this.group && this.tabHeaderStatusLinkEl) {
      this.tabHeaderStatusLinkEl.detach();
      this.tabHeaderStatusLinkEl = null;
    }
  }

  // --- closing ----------------------------------------------------------------------------------

  /**
   * Closes the leaf. Plugins patch this on the prototype, so the close button, the commands,
   * `detachLeavesOfType` and layout replacement all call it.
   */
  detach(): void {
    const workspace = this.workspace;
    const parent = this.parent;
    const view = this.view as unknown as View;
    if (this.detached) return;
    this.detached = true;
    // Whatever `setViewState` is still on its way must not put a view into a closed leaf.
    this.viewStateSeq += 1;
    workspace?.onLeafDetaching(this);
    if (parent) parent.removeChild(this);
    this.tabHeaderEl.detach();
    this.containerEl.detach();
    if (view) {
      if (view.scope) this.app.keymap?.popScope(view.scope);
      void view.close().catch((error) => console.error(error));
    }
    workspace?.onLeafDetached(this, parent);
  }

  // --- presentation -----------------------------------------------------------------------------

  getIcon(): O.IconName {
    try {
      return this.view.getIcon() || 'lucide-file';
    } catch {
      return 'lucide-file';
    }
  }

  getDisplayText(): string {
    try {
      return String(this.view.getDisplayText() ?? '');
    } catch {
      return '';
    }
  }

  onResize(): void {
    try {
      this.view.onResize();
    } catch (error) {
      console.error(error);
    }
  }

  /** Where this leaf is in its history right now, or `null` when there is nothing worth returning to. */
  currentHistoryEntry(): LeafHistoryEntry | null {
    const view: unknown = this.view;
    if (!view || view instanceof EmptyView || view instanceof UnknownView) return null;
    if (view instanceof DeferredView && view.viewState.type === EMPTY_VIEW_TYPE) return null;
    const viewState = this.getViewState();
    return { state: { type: viewState.type, state: viewState.state }, eState: this.getEphemeralState() };
  }

  /** Brings the tab header and the view header in line with the view: title, icon, type, history buttons. */
  updateHeader(): void {
    const view = this.view;
    if (!view) return;
    const title = this.getDisplayText();
    const icon = this.getIcon();
    this.tabHeaderEl.setAttribute('aria-label', title);
    this.tabHeaderEl.setAttribute('data-type', String(view.getViewType()));
    this.tabHeaderInnerTitleEl.setText(title);
    this.tabHeaderInnerIconEl.empty();
    setIcon(this.tabHeaderInnerIconEl, icon);

    const header = view as unknown as Partial<ItemView>;
    if (header.titleEl && header.titleEl.ownerDocument.activeElement !== header.titleEl) header.titleEl.setText(title);
    if (header.backButtonEl) header.backButtonEl.setAttribute('aria-disabled', String(!this.history.canGoBack()));
    if (header.forwardButtonEl) header.forwardButtonEl.setAttribute('aria-disabled', String(!this.history.canGoForward()));
    if (view instanceof FileView && header.titleEl && header.titleParentEl) {
      const file = view.file;
      if (file) header.titleEl.setAttribute('contenteditable', 'true');
      else header.titleEl.removeAttribute('contenteditable');
      header.titleParentEl.empty();
      const folders = file ? file.path.split('/').slice(0, -1) : [];
      for (const folder of folders) {
        header.titleParentEl.createSpan({ cls: 'view-header-breadcrumb', text: folder });
        header.titleParentEl.createSpan({ cls: 'view-header-breadcrumb-separator', text: '/' });
      }
    }
    const parent = this.parent as Partial<WorkspaceMobileDrawer> | null;
    if (parent && typeof parent.updateHeader === 'function') parent.updateHeader();
    this.workspace?.onLeafHeaderChanged(this);
  }

  /** The tab's menu: the view's own items first, then pin, split and close. */
  openPaneMenu(evt: MouseEvent, source: 'more-options' | 'tab-header'): void {
    const workspace = this.workspace;
    const menu = new Menu();
    try {
      this.view.onPaneMenu(menu, source);
    } catch (error) {
      console.error(error);
    }
    const inRoot = this.getRoot() === (workspace.rootSplit as unknown);
    menu.addItem((item) =>
      item
        .setSection('pane')
        .setTitle(this.pinned ? t('menu.unpin') : t('menu.pin'))
        .setIcon(this.pinned ? 'lucide-pin-off' : 'lucide-pin')
        .onClick(() => this.togglePinned()),
    );
    if (inRoot && Platform.canSplit) {
      menu.addItem((item) =>
        item
          .setSection('pane')
          .setTitle(t('menu.split-right'))
          .setIcon('lucide-separator-vertical')
          .onClick(() => void workspace.duplicateLeaf(this, 'split', 'vertical')),
      );
      menu.addItem((item) =>
        item
          .setSection('pane')
          .setTitle(t('menu.split-down'))
          .setIcon('lucide-separator-horizontal')
          .onClick(() => void workspace.duplicateLeaf(this, 'split', 'horizontal')),
      );
    }
    menu.addItem((item) => item.setSection('close').setTitle(t('menu.close')).setIcon('lucide-x').onClick(() => this.detach()));
    if (inRoot) {
      menu.addItem((item) =>
        item
          .setSection('close')
          .setTitle(t('menu.close-others'))
          .onClick(() => workspace.closeOthers(this)),
      );
    }
    workspace.trigger('leaf-menu', menu, this);
    menu.showAtMouseEvent(evt);
  }

  serialize(): LayoutNode {
    const node = super.serialize();
    // Between the placeholder and the built view's `setState` the view answers with an empty state
    // (a file view: no file); a layout written in that moment must not lose the tab's content.
    node.state = this.deferredLoad && this.deferredState ? { ...this.deferredState } : this.getViewState();
    if (this.pinned) node.pinned = true;
    if (this.group) node.group = this.group;
    return node;
  }
}
