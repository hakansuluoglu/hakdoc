// `app.workspace`: the item tree, the active leaf, layout readiness and the layout file.
// Contracts: design/seams.md §2.3 (what holds at which boot phase), §4.1 (events), §5 (methods plugins
// patch); design/compat/plugin-loader.md §4.4 and §6.11; vault-format §1.6.
import type { Extension } from '@codemirror/state';
import type * as O from 'obsidian';
import { Events } from '../base/events';
import { Scope } from '../base/keymap';
import { parseLinktext } from '../base/links';
import { onPlatformProfileChange, Platform } from '../base/platform';
import { debounce } from '../base/util';
import { MarkdownView } from '../editor/markdown-view';
import type { EditorSuggestManager } from '../editor/internal';
import { setIcon } from '../icons/icons';
import { asInternal, type AppInternal } from '../internal';
import { TFile } from '../vault/files';
import { EMPTY_VIEW_TYPE } from './empty-view';
import type * as I from './internal';
import {
  iterateLeaves,
  WorkspaceFloating,
  WorkspaceMobileDrawer,
  WorkspaceRoot,
  WorkspaceSplit,
  WorkspaceTabs,
  type LayoutNode,
  type WorkspaceItem,
  type WorkspaceParent,
} from './items';
import { defaultLayout, DESKTOP_LAYOUT_NAME, importDesktopLayout, isLayoutData, MOBILE_LAYOUT_NAME, RecentFileTracker, type LayoutData } from './layout';
import { WorkspaceLeaf } from './leaf';
import type { SavedViewState } from './placeholder-views';
import { ProtocolHandler, safeNotice } from './protocol-handler';
import { makeClickable, WorkspaceRibbon } from './ribbon';
import { t } from './strings';
import { installDrawerSwipe } from './swipe';
import { installTabDragAndDrop } from './tab-dnd';
import { FileView } from './views';

const SAVE_DELAY_MS = 1000;
const RESIZE_DELAY_MS = 20;
// A view whose `onOpen` never settles must not hold up the boot.
const VIEW_LOAD_TIMEOUT_MS = 8000;
const CLOSED_TABS_LIMIT = 20;

interface ClosedTab {
  state: SavedViewState;
  eState: unknown;
  groupId: string | null;
  index: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class Workspace extends Events implements O.Workspace, I.WorkspaceInternal, I.WorkspaceBoot {
  app: AppInternal;
  leftSplit: WorkspaceMobileDrawer;
  rightSplit: WorkspaceMobileDrawer;
  leftRibbon: WorkspaceRibbon;
  rightRibbon: WorkspaceRibbon;
  rootSplit: WorkspaceRoot;
  floatingSplit: WorkspaceFloating | null;
  activeLeaf: WorkspaceLeaf | null;
  activeTabGroup: WorkspaceTabs | null;
  containerEl: HTMLElement;
  layoutReady: boolean;
  onLayoutReadyCallbacks: I.LayoutReadyCallback[] | null;
  layoutReadyCallbacksDone: Promise<void> | null;
  hoverLinkSources: Record<string, O.HoverLinkSource>;
  editorExtensions: Extension[];
  editorSuggest: EditorSuggestManager;
  _activeEditor: O.MarkdownFileInfo | null;
  protocolHandler: ProtocolHandler;
  leftSidebarToggleButtonEl: HTMLElement;
  rightSidebarToggleButtonEl: HTMLElement;
  /** The scrim behind a drawer that lies over the content. */
  drawerBackdropEl: HTMLElement;
  requestSaveLayout: O.Debouncer<[], Promise<void>>;
  requestResize: O.Debouncer<[], void>;
  requestActiveLeafEvents: O.Debouncer<[], void>;
  requestUpdateLayout: O.Debouncer<[], void>;
  requestLayoutChangeEvents: O.Debouncer<[], void>;
  recentFileTracker: RecentFileTracker;
  lastActiveFile: O.TFile | null;
  undoHistory: ClosedTab[];
  scope: O.Scope;
  mobileFileInfos: unknown[];
  /** True once the tree of a layout is in place; from then on a tab that comes on show loads its view. */
  layoutLoaded: boolean;
  /** Leaves created before the layout existed; they become tabs of the main area when it loads. */
  pendingLeaves: WorkspaceLeaf[];
  /** The `floating` value of the layout file, written back unchanged (no pop-outs here). */
  savedFloating: unknown;
  // What the last active-leaf notification reported, to tell a real change from a repeat.
  lastEventLeaf: WorkspaceLeaf | null;
  lastEventView: O.View | null;
  activeLeafEventsFired: boolean;
  lastSavedLayout: string | null;
  replacingLayout: boolean;
  syncingGroup: boolean;
  stopProfileWatch: (() => void) | null;

  constructor(app: AppInternal, parts: I.WorkspaceParts) {
    super();
    this.app = app;
    this.containerEl = parts.containerEl;
    this.editorSuggest = parts.editorSuggest;

    // `null`, not `undefined`: plugins compare against `null` during their `onload` (PL §4.1).
    this.leftSplit = null as unknown as WorkspaceMobileDrawer;
    this.rightSplit = null as unknown as WorkspaceMobileDrawer;
    this.rootSplit = null as unknown as WorkspaceRoot;
    this.floatingSplit = null;
    this.activeLeaf = null;
    this.activeTabGroup = null;
    this._activeEditor = null;
    this.layoutReady = false;
    this.layoutLoaded = false;
    this.onLayoutReadyCallbacks = [];
    this.layoutReadyCallbacksDone = null;

    this.hoverLinkSources = {};
    this.editorExtensions = [];
    this.protocolHandler = new ProtocolHandler();
    this.recentFileTracker = new RecentFileTracker();
    this.lastActiveFile = null;
    this.undoHistory = [];
    this.scope = new Scope(app.scope);
    this.mobileFileInfos = [];
    this.pendingLeaves = [];
    this.savedFloating = undefined;
    this.lastEventLeaf = null;
    this.lastEventView = null;
    this.activeLeafEventsFired = false;
    this.lastSavedLayout = null;
    this.replacingLayout = false;
    this.syncingGroup = false;
    this.stopProfileWatch = null;

    // The ribbon takes buttons from the first plugin on; the left drawer adopts it when the layout loads.
    this.leftRibbon = new WorkspaceRibbon(this, 'left');
    this.rightRibbon = new WorkspaceRibbon(this, 'right');

    this.leftSidebarToggleButtonEl = this.createSidebarToggle('left');
    this.rightSidebarToggleButtonEl = this.createSidebarToggle('right');
    this.drawerBackdropEl = createDiv({ cls: 'workspace-drawer-backdrop', attr: { 'aria-label': t('drawer.close') } });
    this.drawerBackdropEl.style.display = 'none';
    this.drawerBackdropEl.addEventListener('click', () => this.closeOverlayDrawers());
    // The workspace never scrolls as a whole. Its box clips a drawer while it slides in, and a
    // clipped box still scrolls when something inside that drawer is focused or scrolled into view
    // before it has arrived (a plugin focusing its input on open). The workspace then stayed shifted
    // sideways, and the next press landed on whatever moved under the finger when it snapped back.
    this.containerEl.addEventListener('scroll', () => {
      const el = this.containerEl;
      if (el.scrollLeft !== 0) el.scrollLeft = 0;
      if (el.scrollTop !== 0) el.scrollTop = 0;
    });

    // The notifiers behind the four events that wait for readiness (seams Decision 23). Each calls
    // its method through `this`, so the methods stay patchable.
    this.requestActiveLeafEvents = debounce(() => this.onActiveLeafEvents(), 0);
    this.requestLayoutChangeEvents = debounce(() => this.onLayoutChangeEvents(), 10);
    this.requestResize = debounce(() => this.onResize(), RESIZE_DELAY_MS);
    this.requestUpdateLayout = debounce(() => this.updateLayout(), 0);
    this.requestSaveLayout = debounce(() => this.saveLayout(), SAVE_DELAY_MS, true);

    app.viewRegistry?.on('view-registered', (type: string) => this.onViewRegistryChange(type));
    app.viewRegistry?.on('view-unregistered', (type: string) => this.onViewRegistryChange(type));

    installTabDragAndDrop(this);
    installDrawerSwipe(this);
  }

  // The public event names, then any other name: plugins use names of their own on the workspace.
  on(name: 'quick-preview', callback: (file: O.TFile, data: string) => any, ctx?: any): O.EventRef;
  on(name: 'resize', callback: () => any, ctx?: any): O.EventRef;
  on(name: 'active-leaf-change', callback: (leaf: O.WorkspaceLeaf | null) => any, ctx?: any): O.EventRef;
  on(name: 'file-open', callback: (file: O.TFile | null) => any, ctx?: any): O.EventRef;
  on(name: 'layout-change', callback: () => any, ctx?: any): O.EventRef;
  on(name: 'window-open', callback: (win: O.WorkspaceWindow, window: Window) => any, ctx?: any): O.EventRef;
  on(name: 'window-close', callback: (win: O.WorkspaceWindow, window: Window) => any, ctx?: any): O.EventRef;
  on(name: 'css-change', callback: () => any, ctx?: any): O.EventRef;
  on(name: 'file-menu', callback: (menu: O.Menu, file: O.TAbstractFile, source: string, leaf?: O.WorkspaceLeaf) => any, ctx?: any): O.EventRef;
  on(name: 'files-menu', callback: (menu: O.Menu, files: O.TAbstractFile[], source: string, leaf?: O.WorkspaceLeaf) => any, ctx?: any): O.EventRef;
  on(name: 'url-menu', callback: (menu: O.Menu, url: string) => any, ctx?: any): O.EventRef;
  on(name: 'editor-menu', callback: (menu: O.Menu, editor: O.Editor, info: O.MarkdownView | O.MarkdownFileInfo) => any, ctx?: any): O.EventRef;
  on(name: 'editor-change', callback: (editor: O.Editor, info: O.MarkdownView | O.MarkdownFileInfo) => any, ctx?: any): O.EventRef;
  on(name: 'property-menu', callback: (menu: O.Menu, properties: string[], source: string) => any, ctx?: any): O.EventRef;
  on(name: 'editor-paste', callback: (evt: ClipboardEvent, editor: O.Editor, info: O.MarkdownView | O.MarkdownFileInfo) => any, ctx?: any): O.EventRef;
  on(name: 'editor-drop', callback: (evt: DragEvent, editor: O.Editor, info: O.MarkdownView | O.MarkdownFileInfo) => any, ctx?: any): O.EventRef;
  on(name: 'quit', callback: (tasks: O.Tasks) => any, ctx?: any): O.EventRef;
  on<K extends keyof I.WorkspaceEventMap & string>(name: K, callback: (...args: I.WorkspaceEventMap[K]) => any, ctx?: any): O.EventRef;
  on(name: string, callback: (...data: any[]) => any, ctx?: any): O.EventRef;
  on(name: string, callback: (...data: any[]) => any, ctx?: any): O.EventRef {
    return super.on(name, callback, ctx);
  }

  // =============================================================================================
  // Layout readiness
  // =============================================================================================

  /**
   * Runs `callback` at once when the queue is gone, otherwise queues it. The test is the queue, not
   * `layoutReady`: a callback registered from a `layout-ready` listener still joins the queue.
   */
  onLayoutReady(callback: () => any): void {
    const queue = this.onLayoutReadyCallbacks;
    if (queue) {
      // `app.plugins` is constructed after the workspace, hence the late, optional read.
      queue.push({ pluginId: this.app.plugins?.loadingPluginId ?? null, callback });
      return;
    }
    callback();
  }

  /**
   * Phase 8. Order (PL §4.4): flag, the two timers (layout-change 10 ms, active leaf 0 ms),
   * `layout-ready` synchronously, queue to `null`, then the drain with a zero-delay sleep before each
   * callback. Listeners therefore see layout-ready, active-leaf-change, the callbacks, layout-change.
   */
  markLayoutReady(): void {
    if (this.layoutReady) return;
    this.layoutReady = true;
    this.requestLayoutChangeEvents();
    this.requestActiveLeafEvents();
    this.trigger('layout-ready');
    const queue = this.onLayoutReadyCallbacks ?? [];
    this.onLayoutReadyCallbacks = null;
    this.layoutReadyCallbacksDone = this.drainLayoutReadyCallbacks(queue);
    this.requestResize();
    void this.layoutReadyCallbacksDone.then(() => this.nameDeferredLeaves());
  }

  /**
   * A tab that waits for its first showing knows its name and icon only from the saved layout. The
   * layout of a new vault (and one saved before the names were known) has neither, and the pane
   * picker of a drawer would list such tabs as blank rows. They are built once, after start-up, one
   * after another; the layout saved next carries their names and they wait again from then on.
   */
  private async nameDeferredLeaves(): Promise<void> {
    const unnamed: WorkspaceLeaf[] = [];
    this.iterateAllLeaves((leaf) => {
      const view = (leaf as WorkspaceLeaf).view as unknown as { viewState?: SavedViewState };
      if (!(leaf as WorkspaceLeaf).isDeferred || !view.viewState) return;
      if (!view.viewState.title && this.isViewRegistered(view.viewState.type)) unnamed.push(leaf as WorkspaceLeaf);
    });
    if (unnamed.length === 0) return;
    for (const leaf of unnamed) {
      await sleep(0);
      // Closed, shown or replaced with the layout while the others were being built.
      if (leaf.detached || !leaf.isDeferred) continue;
      leaf.namingBuild = true;
      try {
        await leaf.loadIfDeferred();
      } catch (error) {
        console.error(error);
      } finally {
        leaf.namingBuild = false;
      }
    }
    this.requestSaveLayout();
  }

  private async drainLayoutReadyCallbacks(queue: I.LayoutReadyCallback[]): Promise<void> {
    for (const entry of queue) {
      await sleep(0);
      try {
        const result = entry.callback() as unknown;
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          (result as Promise<unknown>).then(undefined, (error) => console.error(error));
        }
      } catch (error) {
        console.error(error);
        if (entry.pluginId) safeNotice(t('notice.plugin-error', { id: entry.pluginId }));
      }
    }
  }

  /** Body of `requestActiveLeafEvents`: `active-leaf-change`, then `file-open`. Silent until the layout is ready. */
  onActiveLeafEvents(): void {
    // Not while a layout is being swapped in either: `activeLeaf` is null for a moment then, and
    // `file-open` must never fire without an active leaf (Calendar destructures it).
    if (!this.layoutReady || this.replacingLayout) return;
    const leaf = this.activeLeaf;
    const view = leaf ? leaf.view : null;
    if (!this.activeLeafEventsFired || leaf !== this.lastEventLeaf || view !== this.lastEventView) {
      this.lastEventLeaf = leaf;
      this.lastEventView = view;
      this.trigger('active-leaf-change', leaf);
    }
    const file = this.getActiveFile();
    if (!this.activeLeafEventsFired || file !== this.lastActiveFile) {
      this.lastActiveFile = file;
      this.trigger('file-open', file);
    }
    this.activeLeafEventsFired = true;
  }

  /** Body of `requestLayoutChangeEvents`: `layout-change`. Silent until the layout is ready. */
  onLayoutChangeEvents(): void {
    if (!this.layoutReady) return;
    this.trigger('layout-change');
  }

  /** Body of `requestResize`: tells every leaf on show, then fires `resize`. Silent until the layout is ready. */
  onResize(): void {
    if (!this.layoutReady) return;
    this.iterateVisibleLeaves((leaf) => leaf.onResize());
    this.trigger('resize');
  }

  /** A structural change happened: recompute the layout classes, announce it, save it. */
  onLayoutChange(_leaf?: unknown): void {
    if (this.replacingLayout) return;
    this.updateLayout();
    this.requestLayoutChangeEvents();
    this.requestResize();
    this.requestSaveLayout();
  }

  // =============================================================================================
  // The layout file
  // =============================================================================================

  private layoutPath(name: string): string {
    const vault = this.app.vault;
    return typeof vault.getConfigFile === 'function' ? vault.getConfigFile(name) : `${vault.configDir}/${name}.json`;
  }

  private async readLayoutFile(name: string): Promise<LayoutData | null> {
    let text: string;
    try {
      text = await this.app.vault.adapter.read(this.layoutPath(name));
    } catch {
      return null;
    }
    try {
      const data: unknown = JSON.parse(text);
      if (isLayoutData(data)) return data;
      console.warn(`[workspace] ${name}.json is not a layout; using the default layout`);
    } catch (error) {
      console.warn(`[workspace] ${name}.json is unreadable; using the default layout`, error);
    }
    return null;
  }

  private isViewRegistered(type: string): boolean {
    return type === EMPTY_VIEW_TYPE || !!this.app.viewRegistry?.getViewCreatorByType(type);
  }

  /**
   * Phase 7. Reads the mobile layout file (HakDoc is the mobile profile on every device), falls back
   * to an import of the desktop file, then to the default layout; builds the tree and the visible
   * views. `layoutReady` stays false and the four layout events stay silent until `markLayoutReady`.
   */
  async loadLayout(): Promise<void> {
    let layout = await this.readLayoutFile(MOBILE_LAYOUT_NAME);
    const fromFile = !!layout;
    if (!layout) {
      const desktop = await this.readLayoutFile(DESKTOP_LAYOUT_NAME);
      if (desktop) layout = importDesktopLayout(desktop);
    }
    const fallback = (): LayoutData => defaultLayout((type) => this.isViewRegistered(type));
    try {
      await this.setLayout(layout ?? fallback());
      // What was just read needs no write-back; an imported or default layout is written at the first save.
      if (fromFile) this.lastSavedLayout = JSON.stringify(this.getLayout(), null, 2);
    } catch (error) {
      console.error(error);
      await this.setLayout(fallback());
    }
    this.startWatching();
  }

  private startWatching(): void {
    if (this.stopProfileWatch) return;
    const stopProfile = onPlatformProfileChange(() => this.onProfileChange());
    const onWindowResize = (): void => {
      this.requestResize();
    };
    // Leaving the page (switching apps on a phone) is the last chance to write what is pending: the
    // layout, and the text of every view that waits for its save debounce.
    const onHide = (): void => {
      if (document.visibilityState !== 'hidden') return;
      this.requestSaveLayout.run();
      this.iterateAllLeaves((leaf) => {
        const requestSave = (leaf.view as unknown as { requestSave?: { run?: () => unknown } }).requestSave;
        if (requestSave && typeof requestSave.run === 'function') requestSave.run();
      });
    };
    window.addEventListener('resize', onWindowResize);
    document.addEventListener('visibilitychange', onHide);
    const vault = this.app.vault;
    const refs: O.EventRef[] = [];
    if (vault && typeof vault.on === 'function') {
      refs.push(
        vault.on('rename', (file: O.TAbstractFile, oldPath: string) => {
          this.recentFileTracker.rename(oldPath, file.path);
          this.requestSaveLayout();
        }),
        vault.on('delete', (file: O.TAbstractFile) => {
          this.recentFileTracker.remove(file.path);
          this.requestSaveLayout();
        }),
      );
    }
    this.stopProfileWatch = () => {
      stopProfile();
      window.removeEventListener('resize', onWindowResize);
      document.removeEventListener('visibilitychange', onHide);
      for (const ref of refs) vault.offref(ref);
    };
  }

  /** Rebuilds the item tree from a layout object of the layout-file shape. */
  async setLayout(layout: Record<string, unknown>): Promise<void> {
    const data = layout as LayoutData;
    this.replacingLayout = true;
    this.layoutLoaded = false;
    try {
      // Leaves of the layout being replaced close the way every tab closes.
      const old: WorkspaceLeaf[] = [];
      this.iterateAllLeaves((leaf) => old.push(leaf as WorkspaceLeaf));
      for (const leaf of old) leaf.detach();
      this.rootSplit?.containerEl.detach();
      this.leftSplit?.containerEl.detach();
      this.rightSplit?.containerEl.detach();
      this.activeLeaf = null;
      this.activeTabGroup = null;

      const usedIds = new Set<string>();
      const idOf = (node: LayoutNode | undefined): string | undefined => {
        const id = node?.id;
        if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id) || usedIds.has(id)) return undefined;
        usedIds.add(id);
        return id;
      };

      const root = new WorkspaceRoot(this, idOf(data.main));
      const mainChildren = data.main?.type === 'split' && Array.isArray(data.main.children) ? (data.main.children as LayoutNode[]) : data.main ? [data.main] : [];
      for (const child of mainChildren) {
        const item = this.buildItem(child, idOf);
        if (item) root.insertChild(root.children.length, item);
      }
      const left = this.buildDrawer(data.left, 'left', idOf);
      const right = this.buildDrawer(data.right, 'right', idOf);

      this.rootSplit = root;
      this.leftSplit = left;
      this.rightSplit = right;
      this.floatingSplit = new WorkspaceFloating(this);
      this.savedFloating = data.floating;
      if (!this.firstTabGroup()) {
        const tabs = new WorkspaceTabs(this);
        root.insertChild(0, tabs);
        tabs.insertChild(0, this.newLeaf());
      }
      // Leaves handed out before the layout existed become tabs now.
      const mainTabs = this.firstTabGroup() as WorkspaceTabs;
      for (const leaf of this.pendingLeaves.splice(0)) mainTabs.insertChild(mainTabs.children.length, leaf);

      left.innerEl.prepend(this.leftRibbon.containerEl);
      this.containerEl.append(left.containerEl, root.containerEl, right.containerEl, this.drawerBackdropEl);
      this.leftRibbon.load(data['left-ribbon']);
      this.recentFileTracker.load(data.lastOpenFiles);
      this.layoutLoaded = true;

      for (const drawer of [left, right]) if (drawer.isDocked() && !drawer.pinnedCollapsed) drawer.expand();

      // The saved active leaf, unless it sits in a closed drawer; otherwise the tab on show in the main area.
      let active = typeof data.active === 'string' ? this.getLeafById(data.active) : null;
      if (active) {
        const top = active.getRoot();
        if (top instanceof WorkspaceMobileDrawer && top.collapsed) active = null;
      }
      if (!active) active = mainTabs.children[mainTabs.currentTab] ?? mainTabs.children[0] ?? null;

      const visible: WorkspaceLeaf[] = [];
      this.iterateVisibleLeaves((leaf) => visible.push(leaf));
      if (active && !visible.includes(active)) visible.push(active);
      await Promise.all(visible.map((leaf) => Promise.race([leaf.loadIfDeferred(), sleep(VIEW_LOAD_TIMEOUT_MS)]).catch((error) => console.error(error))));

      // Without a main area in the file, the most recent file is opened (VF §1.6 load fallbacks).
      if (!data.main && active) {
        const recent = this.recentFileTracker.lastOpenFiles[0];
        const file = recent ? this.app.vault.getAbstractFileByPath(recent) : null;
        if (file instanceof TFile) await active.openFile(file, { active: false });
      }

      this.replacingLayout = false;
      if (active) this.setActiveLeaf(active, { focus: false });
      this.updateLayout();
      this.updateDrawerState();
    } finally {
      this.replacingLayout = false;
      this.layoutLoaded = true;
    }
  }

  private buildItem(node: LayoutNode | undefined, idOf: (node: LayoutNode | undefined) => string | undefined): WorkspaceItem | null {
    if (!node || typeof node !== 'object') return null;
    const dimension = typeof node.dimension === 'number' && node.dimension > 0 ? node.dimension : null;
    const children = Array.isArray(node.children) ? (node.children as LayoutNode[]) : [];
    if (node.type === 'split') {
      const split = new WorkspaceSplit(this, node.direction === 'horizontal' ? 'horizontal' : 'vertical', idOf(node));
      for (const child of children) {
        const item = this.buildItem(child, idOf);
        if (item) split.insertChild(split.children.length, item);
      }
      if (split.children.length === 0) return null;
      split.setDimension(dimension);
      return split;
    }
    if (node.type === 'tabs') {
      const tabs = new WorkspaceTabs(this, idOf(node));
      for (const child of children) {
        const leaf = this.buildLeaf(child, idOf);
        if (leaf) tabs.insertChild(tabs.children.length, leaf);
      }
      if (tabs.children.length === 0) return null;
      const current = typeof node.currentTab === 'number' ? node.currentTab : 0;
      tabs.currentTab = Math.max(0, Math.min(tabs.children.length - 1, current));
      tabs.stacked = node.stacked === true;
      tabs.updateTabDisplay();
      tabs.setDimension(dimension);
      return tabs;
    }
    if (node.type === 'leaf') {
      // A bare leaf where a tab group belongs: give it one.
      const leaf = this.buildLeaf(node, idOf);
      if (!leaf) return null;
      const tabs = new WorkspaceTabs(this);
      tabs.insertChild(0, leaf);
      tabs.setDimension(dimension);
      return tabs;
    }
    return null;
  }

  private buildLeaf(node: LayoutNode | undefined, idOf: (node: LayoutNode | undefined) => string | undefined): WorkspaceLeaf | null {
    if (!node || node.type !== 'leaf') return null;
    const leaf = this.newLeaf(idOf(node));
    const saved = node.state as SavedViewState | undefined;
    // Every restored leaf starts deferred; the ones on show are loaded through `setViewState` afterwards.
    if (saved && typeof saved.type === 'string' && saved.type !== EMPTY_VIEW_TYPE) leaf.setDeferred(saved);
    if (node.pinned === true || saved?.pinned === true) leaf.setPinned(true);
    if (typeof node.group === 'string' && node.group) leaf.setGroup(node.group);
    return leaf;
  }

  private buildDrawer(node: LayoutNode | undefined, side: 'left' | 'right', idOf: (node: LayoutNode | undefined) => string | undefined): WorkspaceMobileDrawer {
    const drawer = new WorkspaceMobileDrawer(this, side, idOf(node));
    if (!node || typeof node !== 'object') return drawer;
    const leaves: LayoutNode[] = [];
    const collect = (item: LayoutNode | undefined): void => {
      if (!item || typeof item !== 'object') return;
      if (item.type === 'leaf') leaves.push(item);
      else if (Array.isArray(item.children)) for (const child of item.children as LayoutNode[]) collect(child);
    };
    collect(node);
    for (const child of leaves) {
      const leaf = this.buildLeaf(child, idOf);
      if (leaf) drawer.insertChild(drawer.children.length, leaf);
    }
    const current = typeof node.currentTab === 'number' ? node.currentTab : 0;
    drawer.currentTab = Math.max(0, Math.min(Math.max(0, drawer.children.length - 1), current));
    drawer.pinned = node.pinned === true;
    drawer.pinnedSize = typeof node.pinnedSize === 'number' && node.pinnedSize > 0 ? node.pinnedSize : null;
    drawer.pinnedCollapsed = drawer.pinned && node.collapsed === true;
    drawer.updateTabDisplay();
    drawer.updateProfile();
    return drawer;
  }

  /** The layout in the shape of the layout file (VF §1.6). */
  getLayout(): Record<string, unknown> {
    const layout: Record<string, unknown> = {};
    if (!this.rootSplit) return layout;
    layout.main = this.rootSplit.serialize();
    layout.left = this.leftSplit.serialize();
    layout.right = this.rightSplit.serialize();
    layout['left-ribbon'] = this.leftRibbon.serialize();
    if (this.savedFloating !== undefined) layout.floating = this.savedFloating;
    if (this.activeLeaf) layout.active = this.activeLeaf.id;
    layout.lastOpenFiles = this.recentFileTracker.serialize();
    return layout;
  }

  async changeLayout(workspace: any): Promise<void> {
    await this.setLayout(workspace);
    this.onLayoutChange();
    this.requestActiveLeafEvents();
  }

  /** Writes the layout file now. Nothing is written before the layout is ready, or when nothing changed. */
  async saveLayout(): Promise<void> {
    if (!this.layoutReady || !this.rootSplit) return;
    const text = JSON.stringify(this.getLayout(), null, 2);
    if (text === this.lastSavedLayout) return;
    try {
      await this.app.vault.adapter.write(this.layoutPath(MOBILE_LAYOUT_NAME), text);
      this.lastSavedLayout = text;
    } catch (error) {
      console.error('[workspace] could not save the layout', error);
    }
  }

  // =============================================================================================
  // Creating leaves
  // =============================================================================================

  /** A fresh leaf (an empty tab) that belongs to this workspace and to no parent yet. */
  private newLeaf(id?: string): WorkspaceLeaf {
    const leaf = new WorkspaceLeaf(this.app, id);
    leaf.workspace = this;
    return leaf;
  }

  private firstTabGroup(): WorkspaceTabs | null {
    let found: WorkspaceTabs | null = null;
    const walk = (item: WorkspaceItem): void => {
      if (found) return;
      if (item instanceof WorkspaceTabs) found = item;
      else for (const child of (item as WorkspaceParent).children ?? []) walk(child);
    };
    if (this.rootSplit) walk(this.rootSplit);
    return found;
  }

  /** Every tab group of the main area, in reading order. */
  getRootTabGroups(): WorkspaceTabs[] {
    const groups: WorkspaceTabs[] = [];
    const walk = (item: WorkspaceItem): void => {
      if (item instanceof WorkspaceTabs) groups.push(item);
      else for (const child of (item as WorkspaceParent).children ?? []) walk(child);
    };
    if (this.rootSplit) walk(this.rootSplit);
    return groups;
  }

  /** The tab group new tabs go to: that of the most recent leaf of the main area. */
  private preferredTabGroup(): WorkspaceTabs {
    const recent = this.getMostRecentLeaf();
    if (recent && recent.parent instanceof WorkspaceTabs) return recent.parent;
    const first = this.firstTabGroup();
    if (first) return first;
    const tabs = new WorkspaceTabs(this);
    this.rootSplit.insertChild(0, tabs);
    return tabs;
  }

  /** A new, empty tab in `tabs` (at the end unless `index` is given). It is not brought to the front. */
  createLeafInTabGroup(tabs: WorkspaceTabs | WorkspaceMobileDrawer, index?: number): WorkspaceLeaf {
    const leaf = this.newLeaf();
    tabs.insertChild(index ?? tabs.children.length, leaf);
    this.onLayoutChange();
    return leaf;
  }

  createLeafInParent(parent: O.WorkspaceSplit, index: number): WorkspaceLeaf {
    const target = parent as unknown as WorkspaceItem;
    if (target instanceof WorkspaceTabs || target instanceof WorkspaceMobileDrawer) return this.createLeafInTabGroup(target, index);
    const tabs = new WorkspaceTabs(this);
    (target as WorkspaceSplit).insertChild(index, tabs);
    return this.createLeafInTabGroup(tabs, 0);
  }

  createLeafBySplit(leaf: O.WorkspaceLeaf, direction: O.SplitDirection = 'vertical', before: boolean = false): WorkspaceLeaf {
    const source = leaf as WorkspaceLeaf;
    const tabs = source.parent;
    // No splits on the phone and none inside a drawer: a new tab next to the leaf instead.
    if (!(tabs instanceof WorkspaceTabs) || !Platform.canSplit) {
      const group = tabs ?? this.preferredTabGroup();
      return this.createLeafInTabGroup(group, group.children.indexOf(source) + 1);
    }
    const newTabs = this.insertTabGroupBeside(tabs, direction, before);
    const newLeaf = this.newLeaf();
    newTabs.insertChild(0, newLeaf);
    this.onLayoutChange();
    return newLeaf;
  }

  /** A new, still empty tab group next to `tabs`: a sibling when the split runs that way, otherwise in a new split. */
  private insertTabGroupBeside(tabs: WorkspaceTabs, direction: O.SplitDirection, before: boolean): WorkspaceTabs {
    const split = tabs.parent;
    const newTabs = new WorkspaceTabs(this);
    const index = split.children.indexOf(tabs);
    if (split.direction === direction) {
      // The new pane takes half of the pane it was split from.
      split.recomputeDimensions();
      const half = (tabs.dimension ?? 100) / 2;
      tabs.setDimension(half);
      newTabs.setDimension(half);
      split.insertChild(before ? index : index + 1, newTabs);
    } else {
      const inner = new WorkspaceSplit(this, direction);
      split.replaceChild(index, inner);
      // The new split took over the pane's share; inside it the two halves start equal.
      tabs.setDimension(null);
      inner.insertChild(0, tabs);
      inner.insertChild(before ? 0 : 1, newTabs);
    }
    return newTabs;
  }

  splitActiveLeaf(direction?: O.SplitDirection): WorkspaceLeaf {
    const base = this.activeLeaf && this.activeLeaf.getRoot() === this.rootSplit ? this.activeLeaf : this.getMostRecentLeaf();
    if (!base) return this.getLeaf(true);
    return this.createLeafBySplit(base, direction);
  }

  duplicateLeaf(leaf: O.WorkspaceLeaf, direction?: O.SplitDirection): Promise<WorkspaceLeaf>;
  duplicateLeaf(leaf: O.WorkspaceLeaf, leafType: O.PaneType | boolean, direction?: O.SplitDirection): Promise<WorkspaceLeaf>;
  async duplicateLeaf(leaf: O.WorkspaceLeaf, how?: O.SplitDirection | O.PaneType | boolean, direction?: O.SplitDirection): Promise<WorkspaceLeaf> {
    const source = leaf as WorkspaceLeaf;
    let target: WorkspaceLeaf;
    if (how === undefined || how === 'vertical' || how === 'horizontal') target = this.createLeafBySplit(source, how);
    else if (how === 'split') target = this.createLeafBySplit(source, direction);
    else if (source.parent instanceof WorkspaceTabs) target = this.createLeafInTabGroup(source.parent, source.parent.children.indexOf(source) + 1);
    else target = this.getLeaf(true);
    await source.loadIfDeferred();
    const viewState = source.getViewState();
    await target.setViewState({ type: viewState.type, state: viewState.state, active: true }, source.getEphemeralState());
    return target;
  }

  getUnpinnedLeaf(): WorkspaceLeaf {
    return this.getLeaf(false);
  }

  private isNavigable(leaf: WorkspaceLeaf): boolean {
    return !leaf.pinned && leaf.view.navigation !== false;
  }

  getLeaf(newLeaf?: 'split', direction?: O.SplitDirection): WorkspaceLeaf;
  getLeaf(newLeaf?: O.PaneType | boolean): WorkspaceLeaf;
  getLeaf(newLeaf?: O.PaneType | boolean, direction?: O.SplitDirection): WorkspaceLeaf {
    if (!this.rootSplit) {
      // Before the layout exists (a plugin's `onload`): hand out a leaf that joins the main area later.
      const pending = this.newLeaf();
      this.pendingLeaves.push(pending);
      return pending;
    }
    if (newLeaf === 'split' && Platform.canSplit) {
      const base = this.getMostRecentLeaf();
      if (base) return this.createLeafBySplit(base, direction);
    }
    // A pop-out window cannot exist in a browser tab; a new tab is the closest thing.
    if (newLeaf === true || newLeaf === 'tab' || newLeaf === 'split' || newLeaf === 'window') {
      const tabs = this.preferredTabGroup();
      return this.createLeafInTabGroup(tabs, tabs.children.length === 0 ? 0 : tabs.currentTab + 1);
    }
    const active = this.activeLeaf;
    if (active && active.getRoot() === this.rootSplit && this.isNavigable(active)) return active;
    const recent = this.getMostRecentLeaf();
    if (recent && this.isNavigable(recent)) return recent;
    const tabs = this.preferredTabGroup();
    return this.createLeafInTabGroup(tabs, tabs.children.length === 0 ? 0 : tabs.currentTab + 1);
  }

  moveLeafToPopout(_leaf: O.WorkspaceLeaf, _data?: O.WorkspaceWindowInitData): O.WorkspaceWindow {
    throw new Error('Popout windows are not supported on this platform.');
  }

  openPopoutLeaf(_data?: O.WorkspaceWindowInitData): WorkspaceLeaf {
    return this.getLeaf('tab');
  }

  /** A new leaf in a drawer; `split` has no meaning there (a drawer has no tab groups). */
  getSideLeaf(side: unknown, _split?: unknown): WorkspaceLeaf | null {
    const drawer = side instanceof WorkspaceMobileDrawer ? side : side === 'right' || side === 'secondary' ? this.rightSplit : this.leftSplit;
    if (!drawer) return null;
    return this.createLeafInTabGroup(drawer);
  }

  getLeftLeaf(_split: boolean): WorkspaceLeaf | null {
    return this.leftSplit ? this.getSideLeaf(this.leftSplit, _split) : null;
  }

  getRightLeaf(_split: boolean): WorkspaceLeaf | null {
    return this.rightSplit ? this.getSideLeaf(this.rightSplit, _split) : null;
  }

  async ensureSideLeaf(type: string, side: O.Side, options?: { active?: boolean; split?: boolean; reveal?: boolean; state?: any }): Promise<WorkspaceLeaf> {
    const drawer = side === 'right' || side === 'secondary' ? this.rightSplit : this.leftSplit;
    const existing = this.getLeavesOfType(type);
    let leaf = existing.find((candidate) => candidate.getRoot() === drawer) ?? existing[0] ?? null;
    if (!leaf) {
      leaf = this.getSideLeaf(drawer, options?.split) ?? this.getLeaf(true);
      await leaf.setViewState({ type, state: options?.state, active: options?.active });
    } else if (options?.state !== undefined) {
      await leaf.loadIfDeferred();
      await leaf.setViewState({ type, state: options.state, active: options.active });
    } else if (options?.active) {
      this.setActiveLeaf(leaf, { focus: true });
    }
    if (options?.reveal !== false) await this.revealLeaf(leaf);
    return leaf;
  }

  // =============================================================================================
  // Opening
  // =============================================================================================

  async openLinkText(linktext: string, sourcePath: string, newLeaf?: O.PaneType | boolean, openViewState?: O.OpenViewState): Promise<void> {
    const app = this.app;
    const { path, subpath } = parseLinktext(linktext);
    let file: O.TFile | null = null;
    if (path === '') {
      const source = app.vault.getAbstractFileByPath(sourcePath);
      if (source instanceof TFile) file = source;
    } else {
      file = app.metadataCache.getFirstLinkpathDest(path, sourcePath);
    }
    if (!file) {
      if (path === '') return;
      // An unresolved link creates its note (typings: with `createNewNote`, so the default template applies).
      file = await app.fileManager.createNewNote({ sourcePath, name: path });
    }
    const leaf = this.getLeaf(newLeaf);
    const eState: Record<string, unknown> = { ...(openViewState?.eState ?? {}) };
    if (subpath) eState.subpath = subpath;
    await leaf.openFile(file, { ...openViewState, eState });
  }

  /**
   * Makes `leaf` the active one. Plugins patch this method on the instance, so every focus change in
   * the host (clicks, `revealLeaf`, `openFile` with `active`, layout restore) calls it through `this`.
   */
  setActiveLeaf(leaf: O.WorkspaceLeaf, params?: { focus?: boolean }): void;
  setActiveLeaf(leaf: O.WorkspaceLeaf, pushHistory: boolean, focus: boolean): void;
  setActiveLeaf(leaf: O.WorkspaceLeaf, params?: { focus?: boolean } | boolean, focusArg?: boolean): void {
    const next = leaf as WorkspaceLeaf | null;
    if (!next) return;
    const focus = typeof params === 'object' && params !== null ? !!params.focus : !!focusArg;
    const previous = this.activeLeaf;
    if (previous === next) {
      // Already active: no reset of the active editor, no event (ED §3.3).
      this.showLeaf(next);
      if (focus) {
        if (next.getRoot() === this.rootSplit) this.closeOverlayDrawers();
        this.focusLeaf(next);
      }
      return;
    }
    const keymap = this.app.keymap;
    if (previous?.view?.scope) keymap?.popScope(previous.view.scope);
    this.activeLeaf = next;
    next.activeTime = Date.now();
    this._activeEditor = null;
    this.activeTabGroup = next.parent instanceof WorkspaceTabs ? next.parent : null;
    if (next.view?.scope) keymap?.pushScope(next.view.scope);
    this.showLeaf(next);
    this.updateActiveClasses(previous);
    // Picking something in the main area puts away a drawer that lies over it.
    if (next.getRoot() === this.rootSplit) this.closeOverlayDrawers();
    if (focus) this.focusLeaf(next);
    this.updateLayout();
    this.requestActiveLeafEvents();
    this.requestSaveLayout();
  }

  private showLeaf(leaf: WorkspaceLeaf): void {
    const parent = leaf.parent;
    if (parent && parent.children[parent.currentTab] !== leaf) parent.selectTab(leaf);
    else if (parent && this.layoutLoaded && leaf.isDeferred) void leaf.onShown();
  }

  private focusLeaf(leaf: WorkspaceLeaf): void {
    const el = leaf.view?.containerEl;
    if (!el || el.contains(el.ownerDocument.activeElement)) return;
    // A dialog on top keeps the keyboard: a note that finishes opening behind the quick switcher
    // or the command palette must not pull what is being typed there into itself.
    if (el.ownerDocument.activeElement?.closest('.modal-container')) return;
    // The view is asked first, with the ephemeral-state key made for it (ED §3.5): an editor puts the
    // caret where it belongs. The element itself is the fallback, so the keyboard lands in the pane.
    try {
      leaf.view.setEphemeralState({ focus: true });
    } catch (error) {
      console.error(error);
    }
    if (el.contains(el.ownerDocument.activeElement)) return;
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    try {
      el.focus({ preventScroll: true });
    } catch {
      // A detached or hidden element cannot take focus; nothing to do.
    }
  }

  private updateActiveClasses(previous: WorkspaceLeaf | null): void {
    const active = this.activeLeaf;
    if (previous && previous !== active) {
      previous.containerEl.removeClass('mod-active');
      const group = previous.parent;
      if (group) {
        group.containerEl.removeClass('mod-active');
        group.updateTabDisplay();
      }
    }
    if (active) {
      active.containerEl.addClass('mod-active');
      const group = active.parent;
      if (group) {
        group.containerEl.addClass('mod-active');
        group.updateTabDisplay();
      }
    }
  }

  async revealLeaf(leaf: O.WorkspaceLeaf): Promise<void> {
    const target = leaf as WorkspaceLeaf;
    const parent = target.parent;
    if (!parent) return;
    parent.selectTab(target);
    const top = target.getRoot();
    if (top instanceof WorkspaceMobileDrawer && top.collapsed) top.expand();
    await target.loadIfDeferred();
    this.setActiveLeaf(target, { focus: true });
  }

  // =============================================================================================
  // Looking things up
  // =============================================================================================

  getLeafById(id: string): WorkspaceLeaf | null {
    let found: WorkspaceLeaf | null = null;
    this.iterateAllLeaves((leaf) => {
      if ((leaf as WorkspaceLeaf).id === id) found = leaf as WorkspaceLeaf;
    });
    return found;
  }

  getGroupLeaves(group: string): WorkspaceLeaf[] {
    const leaves: WorkspaceLeaf[] = [];
    if (!group) return leaves;
    this.iterateAllLeaves((leaf) => {
      if ((leaf as WorkspaceLeaf).group === group) leaves.push(leaf as WorkspaceLeaf);
    });
    return leaves;
  }

  getMostRecentLeaf(root?: O.WorkspaceParent): WorkspaceLeaf | null {
    const top = (root as unknown as WorkspaceItem | undefined) ?? this.rootSplit;
    if (!top) return null;
    let recent: WorkspaceLeaf | null = null;
    let onShow: WorkspaceLeaf | null = null;
    let first: WorkspaceLeaf | null = null;
    iterateLeaves(top, (leaf) => {
      first ??= leaf;
      if (!onShow && leaf.parent && leaf.parent.children[leaf.parent.currentTab] === leaf) onShow = leaf;
      if (leaf.activeTime > 0 && (!recent || leaf.activeTime > recent.activeTime)) recent = leaf;
    });
    return recent ?? onShow ?? first;
  }

  getActiveViewOfType<T extends O.View>(type: O.Constructor<T>): T | null {
    const view = this.activeLeaf?.view;
    return view && typeof type === 'function' && view instanceof type ? (view as T) : null;
  }

  /**
   * The file of the active view. A non-file tab of the main area has none; while a sidebar pane is
   * active the answer is the file of the main area's most recent tab.
   */
  getActiveFile(): O.TFile | null {
    const leaf = this.activeLeaf;
    if (!leaf) return null;
    const view: unknown = leaf.view;
    if (view instanceof FileView) return view.file;
    if (leaf.getRoot() === this.rootSplit) return null;
    const recent: unknown = this.getMostRecentLeaf()?.view;
    return recent instanceof FileView ? recent.file : null;
  }

  getActiveFileView(): O.FileView | null {
    const view: unknown = this.activeLeaf?.view;
    if (view instanceof FileView) return view as unknown as O.FileView;
    const recent: unknown = this.getMostRecentLeaf()?.view;
    return recent instanceof FileView ? (recent as unknown as O.FileView) : null;
  }

  iterateRootLeaves(callback: (leaf: O.WorkspaceLeaf) => any): void {
    iterateLeaves(this.rootSplit, (leaf) => {
      callback(leaf);
    });
  }

  /** Works before the layout exists: then there is nothing to iterate. */
  iterateAllLeaves(callback: (leaf: O.WorkspaceLeaf) => any): void {
    const each = (leaf: WorkspaceLeaf): void => {
      callback(leaf);
    };
    iterateLeaves(this.rootSplit, each);
    iterateLeaves(this.leftSplit, each);
    iterateLeaves(this.rightSplit, each);
    iterateLeaves(this.floatingSplit, each);
  }

  /** Leaves whose tab is on show: the front tab of every main-area group and of every open drawer. */
  iterateVisibleLeaves(callback: (leaf: WorkspaceLeaf) => void): void {
    for (const group of this.getRootTabGroups()) {
      const leaf = group.children[group.currentTab];
      if (leaf) callback(leaf);
    }
    for (const drawer of [this.leftSplit, this.rightSplit]) {
      if (!drawer || drawer.collapsed) continue;
      const leaf = drawer.children[drawer.currentTab];
      if (leaf) callback(leaf);
    }
  }

  getLeavesOfType(viewType: string): WorkspaceLeaf[] {
    const leaves: WorkspaceLeaf[] = [];
    this.iterateAllLeaves((leaf) => {
      // A placeholder reports the saved type, so deferred and unknown leaves are found too.
      if (leaf.view && leaf.view.getViewType() === viewType) leaves.push(leaf as WorkspaceLeaf);
    });
    return leaves;
  }

  detachLeavesOfType(viewType: string): void {
    for (const leaf of this.getLeavesOfType(viewType)) leaf.detach();
  }

  getLastOpenFiles(): string[] {
    return this.recentFileTracker.serialize();
  }

  getRecentFiles(_options?: unknown): string[] {
    return this.recentFileTracker.serialize();
  }

  // =============================================================================================
  // Editors, hover sources, protocol actions
  // =============================================================================================

  get activeEditor(): O.MarkdownFileInfo | null {
    return this._activeEditor ?? (this.getActiveViewOfType(MarkdownView as unknown as O.Constructor<O.MarkdownView>) as O.MarkdownFileInfo | null);
  }

  set activeEditor(info: O.MarkdownFileInfo | null) {
    // The active Markdown view is the fallback of the getter; storing it would pin a stale one.
    if ((info as unknown) instanceof MarkdownView) return;
    this._activeEditor = info;
  }

  unsetActiveEditor(info?: O.MarkdownFileInfo): void {
    if (!info || this._activeEditor === info) this._activeEditor = null;
  }

  /** A no-op until the layout is ready; then every Markdown view rebuilds its dynamic extensions. */
  updateOptions(): void {
    if (!this.layoutReady) return;
    this.iterateAllLeaves((leaf) => {
      const view = leaf.view as unknown as { updateOptions?: () => void };
      if ((view as unknown) instanceof MarkdownView && typeof view.updateOptions === 'function') view.updateOptions();
    });
  }

  registerEditorExtension(extension: Extension): void {
    this.editorExtensions.push(extension);
    this.updateOptions();
  }

  unregisterEditorExtension(extension: Extension): void {
    const index = this.editorExtensions.indexOf(extension);
    if (index !== -1) this.editorExtensions.splice(index, 1);
    this.updateOptions();
  }

  iterateCodeMirrors(_callback: (cm: unknown) => unknown): void {}

  registerHoverLinkSource(id: string, info: O.HoverLinkSource): void {
    this.hoverLinkSources[id] = info;
    this.trigger('hover-link-sources-changed');
  }

  unregisterHoverLinkSource(id: string): void {
    delete this.hoverLinkSources[id];
    this.trigger('hover-link-sources-changed');
  }

  /** The pre-1.15 name of `protocolHandler.handlers`, kept for older plugins (PL §8). */
  get protocolHandlers(): Map<string, O.ObsidianProtocolHandler> {
    return this.protocolHandler.handlers;
  }

  registerObsidianProtocolHandler(action: string, handler: O.ObsidianProtocolHandler): void {
    this.protocolHandler.register(action, handler);
  }

  unregisterObsidianProtocolHandler(action: string, handler: O.ObsidianProtocolHandler): void {
    this.protocolHandler.unregister(action, handler);
  }

  handleLinkContextMenu(menu: O.Menu, linktext: string, sourcePath: string, leaf?: O.WorkspaceLeaf): boolean {
    const { path } = parseLinktext(linktext);
    const file = path ? this.app.metadataCache.getFirstLinkpathDest(path, sourcePath) : null;
    if (!file) return false;
    menu.addItem((item) =>
      item
        .setSection('open')
        .setTitle(t('menu.open-new-tab'))
        .setIcon('lucide-file-plus')
        .onClick(() => void this.openLinkText(linktext, sourcePath, 'tab')),
    );
    if (Platform.canSplit) {
      menu.addItem((item) =>
        item
          .setSection('open')
          .setTitle(t('menu.open-to-right'))
          .setIcon('lucide-separator-vertical')
          .onClick(() => void this.openLinkText(linktext, sourcePath, 'split')),
      );
    }
    this.trigger('file-menu', menu, file, 'link-context-menu', leaf);
    return true;
  }

  handleExternalLinkContextMenu(menu: O.Menu, href: string): void {
    menu.addItem((item) =>
      item
        .setSection('open')
        .setTitle(t('menu.open-link'))
        .setIcon('lucide-external-link')
        .onClick(() => {
          window.open(href, '_blank', 'noopener');
        }),
    );
    menu.addItem((item) =>
      item
        .setSection('clipboard')
        .setTitle(t('menu.copy-url'))
        .setIcon('lucide-copy')
        .onClick(() => {
          void navigator.clipboard?.writeText(href).then(
            () => safeNotice(t('notice.copied')),
            () => undefined,
          );
        }),
    );
    this.trigger('url-menu', menu, href);
  }

  // =============================================================================================
  // Layout classes, drawers, profile
  // =============================================================================================

  private createSidebarToggle(side: 'left' | 'right'): HTMLElement {
    const left = side === 'left';
    const el = createDiv({
      cls: ['sidebar-toggle-button', left ? 'mod-primary' : 'mod-secondary', left ? 'mod-left' : 'mod-right'],
      attr: { 'aria-label': left ? t('sidebar.toggle-left') : t('sidebar.toggle-right'), 'aria-expanded': 'false' },
    });
    const iconEl = el.createDiv('clickable-icon');
    setIcon(iconEl, left ? 'sidebar-left' : 'sidebar-right');
    iconEl.querySelector('svg')?.classList.add('sidebar-toggle-button-icon');
    makeClickable(el);
    el.addEventListener('click', () => {
      const drawer = left ? this.leftSplit : this.rightSplit;
      drawer?.toggle();
    });
    return el;
  }

  /**
   * Recomputes what depends on where a tab group sits: `mod-top`, `mod-top-left-space`,
   * `mod-top-right-space`, `mod-visible`, and which groups host the sidebar toggles (DC §3.3, §9, §10).
   */
  updateLayout(): void {
    const root = this.rootSplit;
    if (!root) return;
    const phone = Platform.isPhone;
    const shown = this.activeTabGroup ?? (this.getMostRecentLeaf()?.parent as WorkspaceTabs | undefined) ?? this.firstTabGroup();
    let topLeft: WorkspaceTabs | null = null;
    let topRight: WorkspaceTabs | null = null;
    // Returns whether anything under `item` is on screen. On the phone that is one tab group; the
    // others, and splits that hold none of it, are taken out of the layout inline, like inactive tabs.
    const walk = (item: WorkspaceItem, top: boolean, left: boolean, right: boolean): boolean => {
      if (item instanceof WorkspaceTabs) {
        // The phone shows one group, full screen: it is the top-left and the top-right one at once.
        const only = phone && item === shown;
        const visible = phone ? only : true;
        const isTop = phone ? only : top;
        const isLeft = phone ? only : top && left;
        const isRight = phone ? only : top && right;
        item.containerEl.toggleClass('mod-top', isTop);
        item.containerEl.toggleClass('mod-top-left-space', isLeft);
        item.containerEl.toggleClass('mod-top-right-space', isRight);
        item.containerEl.toggleClass('mod-visible', visible);
        item.containerEl.style.display = visible ? '' : 'none';
        if (isLeft) topLeft = item;
        if (isRight) topRight = item;
        return visible;
      }
      const split = item as WorkspaceSplit;
      const last = split.children.length - 1;
      let any = false;
      split.children.forEach((child, i) => {
        const visible = split.direction === 'vertical' ? walk(child, top, left && i === 0, right && i === last) : walk(child, top && i === 0, left, right);
        any = any || visible;
      });
      if (split !== root) split.containerEl.style.display = any ? '' : 'none';
      return any;
    };
    walk(root, true, true, true);
    const leftHost = topLeft as WorkspaceTabs | null;
    const rightHost = topRight as WorkspaceTabs | null;
    if (leftHost && this.leftSidebarToggleButtonEl.parentElement !== leftHost.tabHeaderContainerEl) {
      leftHost.tabHeaderContainerEl.prepend(this.leftSidebarToggleButtonEl);
    }
    if (rightHost && this.rightSidebarToggleButtonEl.parentElement !== rightHost.tabHeaderContainerEl) {
      rightHost.tabHeaderContainerEl.append(this.rightSidebarToggleButtonEl);
    }
  }

  /** Mirrors the drawers' state on the workspace element, the toggles and the scrim. */
  updateDrawerState(): void {
    const left = this.leftSplit;
    const right = this.rightSplit;
    if (!left || !right) return;
    // Old and new spelling together (DC §14).
    this.containerEl.toggleClass('is-left-sidedock-open', !left.collapsed);
    this.containerEl.toggleClass('is-primary-sidedock-open', !left.collapsed);
    this.containerEl.toggleClass('is-right-sidedock-open', !right.collapsed);
    this.containerEl.toggleClass('is-secondary-sidedock-open', !right.collapsed);
    this.leftSidebarToggleButtonEl.setAttribute('aria-expanded', String(!left.collapsed));
    this.rightSidebarToggleButtonEl.setAttribute('aria-expanded', String(!right.collapsed));
    const overlay = [left, right].some((drawer) => !drawer.collapsed && !drawer.isDocked());
    this.drawerBackdropEl.style.display = overlay ? '' : 'none';
    this.drawerBackdropEl.toggleClass('is-visible', overlay);
  }

  /** Called by a drawer after it opened, closed, or changed its docking. */
  onDrawerToggled(drawer: WorkspaceMobileDrawer): void {
    const other = drawer === this.leftSplit ? this.rightSplit : this.leftSplit;
    // Only one drawer lies over the content at a time.
    if (!drawer.collapsed && !drawer.isDocked() && other && !other.collapsed && !other.isDocked()) other.collapse();
    this.updateDrawerState();
    // A drawer that closed with the active pane in it hands the focus back to the main area. When it
    // closed because the other drawer opened over the content, the pane on show there takes over
    // instead: activating the main area would put the drawer that was just opened away again.
    if (drawer.collapsed && this.activeLeaf && this.activeLeaf.getRoot() === drawer) {
      const replaced = other !== null && !other.collapsed && !other.isDocked();
      const fallback = replaced ? (other.children[other.currentTab] ?? null) : this.getMostRecentLeaf();
      if (fallback) this.setActiveLeaf(fallback, { focus: !replaced });
    }
    if (this.layoutLoaded) this.onLayoutChange();
  }

  closeOverlayDrawers(): void {
    for (const drawer of [this.leftSplit, this.rightSplit]) {
      if (drawer && !drawer.collapsed && !drawer.isDocked()) drawer.collapse();
    }
  }

  /** Phone <-> tablet. The tree, the leaves and their views stay; only the presentation changes. */
  onProfileChange(): void {
    for (const drawer of [this.leftSplit, this.rightSplit]) {
      if (!drawer) continue;
      drawer.updateProfile();
      if (Platform.isPhone) {
        // On the phone every drawer lies over the content, and none starts open.
        if (!drawer.collapsed) drawer.collapse();
      } else if (drawer.pinned) {
        if (!drawer.pinnedCollapsed) drawer.expand();
      } else if (!drawer.collapsed) {
        drawer.collapse();
      }
    }
    this.updateLayout();
    this.updateDrawerState();
    // A tab that was hidden on the phone may be on show now.
    this.iterateVisibleLeaves((leaf) => void leaf.onShown());
    this.requestResize();
  }

  openSettings(): void {
    try {
      this.app.setting?.open();
    } catch (error) {
      console.error(error);
    }
  }

  // =============================================================================================
  // What leaves report back
  // =============================================================================================

  /** A leaf is about to close: remember it for "undo close tab". */
  onLeafDetaching(leaf: WorkspaceLeaf): void {
    if (this.replacingLayout || !this.rootSplit || leaf.getRoot() !== this.rootSplit) return;
    const viewState = leaf.getViewState() as SavedViewState;
    if (viewState.type === EMPTY_VIEW_TYPE) return;
    this.undoHistory.push({
      state: viewState,
      eState: leaf.getEphemeralState(),
      groupId: leaf.parent?.id ?? null,
      index: leaf.parent ? leaf.parent.children.indexOf(leaf) : 0,
    });
    if (this.undoHistory.length > CLOSED_TABS_LIMIT) this.undoHistory.shift();
  }

  /** A leaf has left the tree: tidy up empty containers and keep an active leaf. */
  onLeafDetached(leaf: WorkspaceLeaf, parent: WorkspaceParent | null): void {
    if (this.replacingLayout) return;
    const pending = this.pendingLeaves.indexOf(leaf);
    if (pending !== -1) this.pendingLeaves.splice(pending, 1);
    if (!this.rootSplit) return;
    let group: WorkspaceTabs | null = parent instanceof WorkspaceTabs ? parent : null;
    if (group && group.children.length === 0) {
      if (this.getRootTabGroups().length <= 1) {
        // The main area never runs out of tabs: the last one is replaced by an empty tab.
        group.insertChild(0, this.newLeaf());
      } else {
        this.removeEmptyGroup(group);
        group = null;
      }
    }
    if (this.activeLeaf === leaf) {
      const next = (group ? group.children[group.currentTab] : null) ?? this.getMostRecentLeaf();
      if (next) {
        this.setActiveLeaf(next, { focus: true });
      } else {
        this.activeLeaf = null;
        this.activeTabGroup = null;
        this.requestActiveLeafEvents();
      }
    }
    this.onLayoutChange();
  }

  /** Removes a tab group that has no tabs left and folds splits that are left with one child. */
  removeEmptyGroup(group: WorkspaceTabs): void {
    let item: WorkspaceItem = group;
    let parent = item.parent as WorkspaceSplit | null;
    while (parent) {
      parent.removeChild(item);
      if (parent.children.length > 0 || parent === this.rootSplit) break;
      item = parent;
      parent = item.parent as WorkspaceSplit | null;
    }
    // A split with a single child is that child.
    if (parent && parent !== this.rootSplit && parent.children.length === 1 && parent.parent) {
      const only = parent.children[0] as WorkspaceItem;
      const grand = parent.parent;
      const index = grand.children.indexOf(parent);
      parent.removeChild(only);
      grand.replaceChild(index, only);
    }
    if (this.activeTabGroup === group) this.activeTabGroup = null;
  }

  /** A leaf's view or state changed. */
  onLeafViewChanged(leaf: WorkspaceLeaf): void {
    const group = leaf.parent;
    if (group) group.updateTabDisplay();
    if (leaf === this.activeLeaf || leaf === this.getMostRecentLeaf()) this.requestActiveLeafEvents();
    this.syncGroup(leaf);
    this.onLayoutChange();
  }

  onLeafHeaderChanged(_leaf: WorkspaceLeaf): void {
    this.requestUpdateLayout();
  }

  // Linked tabs follow each other's file (typings: `setGroupMember`).
  private syncGroup(leaf: WorkspaceLeaf): void {
    // A hidden tab built at start-up only to learn its name follows its group, it does not lead it.
    if (this.syncingGroup || !leaf.group || leaf.namingBuild) return;
    const view: unknown = leaf.view;
    if (!(view instanceof FileView) || !view.file) return;
    const file = view.file;
    this.syncingGroup = true;
    try {
      for (const other of this.getGroupLeaves(leaf.group)) {
        if (other === leaf || other.isDeferred) continue;
        const otherView: unknown = other.view;
        if (!(otherView instanceof FileView) || otherView.file === file || !otherView.canAcceptExtension(file.extension)) continue;
        void other.setViewState({ type: otherView.getViewType(), state: { ...otherView.getState(), file: file.path } });
      }
    } finally {
      this.syncingGroup = false;
    }
  }

  // A view type appeared or went away: every loaded leaf of that type is rebuilt, which swaps the
  // placeholder for the real view or back. Not before the layout is ready.
  private onViewRegistryChange(type: string): void {
    if (!this.layoutReady) return;
    for (const leaf of this.getLeavesOfType(type)) {
      if (!leaf.isDeferred) void leaf.rebuildView().catch((error) => console.error(error));
    }
  }

  // =============================================================================================
  // Moving and closing tabs (commands, drag and drop)
  // =============================================================================================

  /** Moves a tab to `index` of a tab group. The view stays alive. */
  moveLeaf(leaf: WorkspaceLeaf, target: WorkspaceTabs, index: number): void {
    const from = leaf.parent;
    if (!from) return;
    let at = Math.max(0, Math.min(index, target.children.length));
    if (from === target) {
      const old = target.children.indexOf(leaf);
      if (at > old) at -= 1;
      if (at === old) return;
    }
    from.removeChild(leaf);
    target.insertChild(at, leaf);
    target.selectTab(leaf);
    if (from !== target && from instanceof WorkspaceTabs && from.children.length === 0) this.removeEmptyGroup(from);
    this.afterLeafMoved(leaf);
  }

  /** Moves a tab into a new pane beside `target`. */
  moveLeafToSplit(leaf: WorkspaceLeaf, target: WorkspaceTabs, direction: O.SplitDirection, before: boolean): void {
    const from = leaf.parent;
    if (!from || (from === target && target.children.length === 1)) return;
    const newTabs = this.insertTabGroupBeside(target, direction, before);
    from.removeChild(leaf);
    newTabs.insertChild(0, leaf);
    newTabs.selectTab(leaf);
    if (from instanceof WorkspaceTabs && from.children.length === 0) this.removeEmptyGroup(from);
    this.afterLeafMoved(leaf);
  }

  private afterLeafMoved(leaf: WorkspaceLeaf): void {
    const previous = this.activeLeaf;
    if (previous === leaf) {
      this.activeTabGroup = leaf.parent instanceof WorkspaceTabs ? leaf.parent : null;
      for (const group of this.getRootTabGroups()) group.containerEl.toggleClass('mod-active', group === leaf.parent);
      leaf.parent.updateTabDisplay();
    } else {
      this.setActiveLeaf(leaf, { focus: true });
    }
    this.onLayoutChange();
  }

  /** Closes the other unpinned tabs of the leaf's group. */
  closeOthers(leaf: WorkspaceLeaf): void {
    const group = leaf.parent;
    if (!group) return;
    for (const other of group.children.slice()) if (other !== leaf && !other.pinned) other.detach();
  }

  /** Reopens the tab closed last. */
  async undoCloseTab(): Promise<void> {
    const closed = this.undoHistory.pop();
    if (!closed) return;
    const group = this.getRootTabGroups().find((candidate) => candidate.id === closed.groupId) ?? this.preferredTabGroup();
    const leaf = this.createLeafInTabGroup(group, closed.index);
    await leaf.setViewState({ type: closed.state.type, state: closed.state.state, pinned: closed.state.pinned, active: true }, closed.eState);
  }
}
