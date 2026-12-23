// The file tree pane (design/compat/dom-and-css.md §4.1): `.nav-header` + `.nav-files-container`,
// no view header. The tree is virtualised and still nested the way themes and plugins expect:
// every `.tree-item-children` starts with a sizing `div` that stands in for the rows above the
// rendered ones, and has the height of all its rows. Rows are found through the layout model
// (layout.ts), never by walking the DOM.
import { Keymap, Menu, Notice, Platform, Scope, TFile, TFolder, View, debounce, setIcon } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import { createClickableIcon } from '@obsidian/ui/widgets';
import type * as O from 'obsidian';
import type { ViewStateResult, WorkspaceLeaf } from 'obsidian';
import type { FileActions } from './actions';
import { TreeDnd, readDropped, type DndHost } from './dnd';
import { ExplorerItem, FileItem, FolderItem, syncChildren, type RowState } from './items';
import { TreeLayout, topLevelOnly, type FolderLayout } from './layout';
import { showFileMenu, showFilesMenu, showRootMenu, showSortMenu, type MenuPosition } from './menu';
import { MoveModal } from './move-modal';
import { InlineRename } from './rename';
import { DEFAULT_SORT_ORDER, comparator, dependsOnTime, isSortOrder, type SortOrder } from './sort';
import { t } from './strings';
import { LongPress } from './touch';

export const FILE_EXPLORER_VIEW_TYPE = 'file-explorer';

/** Per-vault, per-device list of unfolded folders (`app.saveLocalStorage`). */
const UNFOLD_KEY = 'file-explorer-unfold';
/** Config key the sort order is mirrored to, so a fresh layout starts with the last one used. */
const SORT_CONFIG_KEY = 'fileSortOrder';
/** Rows rendered beyond each edge of the viewport. */
const OVERSCAN_ROWS = 12;
/** Used until a real row has been measured, and where nothing has a size (a hidden pane, unit tests). */
const FALLBACK_ROW_PX = 28;
const FALLBACK_VIEWPORT_PX = 1400;

let labelCount = 0;

/** What the view needs from the plugin that owns it. */
export interface ExplorerOwner {
  actions: FileActions;
}

interface StoredState {
  sortOrder?: unknown;
  autoReveal?: unknown;
}

export class FileExplorerView extends View implements DndHost {
  owner: ExplorerOwner;
  actions: FileActions;
  /** `div.nav-header`. */
  navHeaderEl: HTMLElement;
  /** `div.nav-buttons-container`. */
  navButtonsEl: HTMLElement;
  /** `div.nav-files-container`: the scroll container and the tree's one tab stop. */
  filesEl: HTMLElement;
  /** The wrapper around the rows; its first child is the sizer. */
  treeEl: HTMLElement;
  sizerEl: HTMLElement;
  emptyEl: HTMLElement;
  sortOrder: SortOrder = DEFAULT_SORT_ORDER;
  autoReveal = false;
  /** Rows by vault path, for plugins. Items are made on first use; the keys are every shown path. */
  fileItems: Record<string, ExplorerItem>;
  layout: TreeLayout = new TreeLayout();
  /** The page preview opened from a row, if any (the view is the popover's parent). */
  hoverPopover: O.HoverPopover | null = null;

  private items = new Map<O.TAbstractFile, ExplorerItem>();
  private sorted = new Map<O.TFolder, O.TAbstractFile[]>();
  private expanded = new Set<O.TFolder>();
  private selection = new Set<O.TAbstractFile>();
  /** The row the keyboard is on. */
  private focused: O.TAbstractFile | null = null;
  /** Where a Shift range starts. */
  private anchor: O.TAbstractFile | null = null;
  private activeFile: O.TFile | null = null;
  /** Whether the tree is being driven by keys, which is when the focus ring shows. */
  private keyboardMode = false;
  private rendered = new Set<ExplorerItem>();
  private rowPx = 0;
  private basePadding = '';
  private rebuildFrame: number | null = null;
  private renderFrame: number | null = null;
  private rename: InlineRename;
  private dnd: TreeDnd;
  private autoRevealButtonEl!: HTMLElement;
  private collapseButtonEl!: HTMLElement;
  private sortButtonEl!: HTMLElement;
  private saveUnfold = debounce(() => this.storeUnfold(), 300, true);
  /** A note made from the tree waits here until its first name is settled, then it is opened. */
  private openAfterRename: O.TAbstractFile | null = null;
  private longPress: LongPress<ExplorerItem> | null = null;
  private lastPointerType = 'mouse';
  private stateLoaded = false;
  private emptyShown = false;
  private creating = false;

  constructor(leaf: WorkspaceLeaf, owner: ExplorerOwner) {
    super(leaf);
    this.owner = owner;
    this.actions = owner.actions;
    this.icon = 'lucide-folder-closed';
    this.navigation = false;

    this.navHeaderEl = this.containerEl.createDiv('nav-header');
    this.navButtonsEl = this.navHeaderEl.createDiv('nav-buttons-container');
    // The name of the tree is a hidden element, not an `aria-label`: the host shows every
    // `aria-label` as a tooltip, which is right for a button and wrong for a whole pane.
    const labelId = `file-explorer-label-${++labelCount}`;
    this.navHeaderEl.createSpan({ text: t('tree.label'), attr: { id: labelId, hidden: '' } });
    const renameLabelId = `${labelId}-rename`;
    this.navHeaderEl.createSpan({ text: t('rename.label'), attr: { id: renameLabelId, hidden: '' } });
    this.filesEl = this.containerEl.createDiv({
      cls: ['nav-files-container', 'node-insert-event'],
      attr: { tabindex: '0', role: 'tree', 'aria-labelledby': labelId, 'aria-multiselectable': 'true' },
    });
    this.treeEl = this.filesEl.createDiv();
    this.sizerEl = this.treeEl.createDiv();
    this.emptyEl = this.filesEl.createDiv({ cls: 'pane-empty' });
    this.emptyEl.createDiv({ text: t('empty.title') });
    this.emptyEl.createDiv({ cls: 'u-muted', text: t('empty.hint') });
    this.emptyEl.hide();

    this.fileItems = this.createFileItemsProxy();
    this.rename = new InlineRename({
      labelId: renameLabelId,
      apply: (item, name) => this.actions.rename(item.file, name),
      editableName: (item) => this.actions.editableName(item.file),
      done: (item, how, renamed) => this.onRenameDone(item, how, renamed),
    });
    this.dnd = new TreeDnd(this);
    this.scope = new Scope(this.app.scope);
    this.buildHeader();
    this.registerKeys();
  }

  getViewType(): string {
    return FILE_EXPLORER_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t('view.title');
  }

  getState(): Record<string, unknown> {
    return { sortOrder: this.sortOrder, autoReveal: this.autoReveal, showSearch: false, searchQuery: '' };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const stored = (state ?? {}) as StoredState;
    if (isSortOrder(stored.sortOrder)) this.sortOrder = stored.sortOrder;
    else if (!this.stateLoaded) this.sortOrder = this.configuredSortOrder();
    if (typeof stored.autoReveal === 'boolean') this.autoReveal = stored.autoReveal;
    this.stateLoaded = true;
    this.sorted.clear();
    this.updateHeader();
    // Before the pane is open there is nothing to draw; opening draws.
    if (this._loaded) this.rebuild();
    await super.setState(state, result);
  }

  private configuredSortOrder(): SortOrder {
    const configured = asInternal(this.app).vault.getConfig(SORT_CONFIG_KEY);
    return isSortOrder(configured) ? configured : DEFAULT_SORT_ORDER;
  }

  // -------------------------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------------------------

  protected async onOpen(): Promise<void> {
    const app = asInternal(this.app);
    const vault = app.vault;
    if (!this.stateLoaded) this.sortOrder = this.configuredSortOrder();
    this.loadUnfold();
    this.activeFile = this.app.workspace.getActiveFile();

    this.registerEvent(vault.on('create', () => this.onTreeChanged()));
    this.registerEvent(
      vault.on('delete', (file) => {
        this.forget(file);
        this.onTreeChanged();
      }),
    );
    this.registerEvent(
      vault.on('rename', (file) => {
        this.items.get(file)?.syncFile();
        this.saveUnfold();
        this.onTreeChanged();
      }),
    );
    this.registerEvent(
      vault.on('modify', () => {
        if (!dependsOnTime(this.sortOrder)) return;
        this.onTreeChanged();
      }),
    );
    this.registerEvent(
      vault.on('config-changed', (key: string) => {
        if (key === 'showUnsupportedFiles') this.onTreeChanged();
      }),
    );
    this.registerEvent(app.viewRegistry.on('extensions-updated', () => this.onTreeChanged()));
    const workspace = this.app.workspace;
    const followActive = (): void => this.onActiveFileChanged();
    this.registerEvent(workspace.on('file-open', followActive));
    this.registerEvent(workspace.on('active-leaf-change', followActive));
    this.registerEvent(workspace.on('layout-change', followActive));
    this.registerEvent(workspace.on('css-change', () => this.remeasure()));

    const el = this.filesEl;
    this.registerDomEvent(el, 'scroll', () => this.requestRender(), { passive: true });
    this.registerDomEvent(el, 'click', (evt) => this.onClick(evt));
    this.registerDomEvent(el, 'auxclick', (evt) => this.onAuxClick(evt));
    this.registerDomEvent(el, 'mousedown', (evt) => {
      // Stops the browser's middle-click scroll mode; the click opens a new tab instead.
      if (evt.button === 1) evt.preventDefault();
    });
    this.registerDomEvent(el, 'contextmenu', (evt) => this.onContextMenu(evt));
    // Also taps on the header buttons say what kind of pointer is in use.
    this.registerDomEvent(this.containerEl, 'pointerdown', (evt) => (this.lastPointerType = evt.pointerType || 'mouse'), true);
    this.registerDomEvent(el, 'pointerdown', () => this.onPointerDown());
    // Touch has no right button, and iOS sends no `contextmenu`: holding a row opens its menu.
    const longPress = new LongPress<ExplorerItem>(
      el,
      (target) => (this.rename.owns(target) ? null : this.itemAt(target)),
      (item, position) => this.openMenuFor(item.file, position),
    );
    this.longPress = longPress;
    this.register(() => longPress.destroy());
    // Lets the page preview show a note while the pointer rests on its row.
    this.registerDomEvent(el, 'mouseover', (evt) => {
      const item = this.itemAt(evt.target);
      if (!item || !(item.file instanceof TFile) || this.rename.active) return;
      if (evt.relatedTarget instanceof Node && item.selfEl.contains(evt.relatedTarget)) return;
      this.app.workspace.trigger('hover-link', { event: evt, source: FILE_EXPLORER_VIEW_TYPE, hoverParent: this, targetEl: item.selfEl, linktext: item.file.path, sourcePath: '' });
    });
    this.registerDomEvent(el, 'focus', () => this.onFocus());
    this.registerDomEvent(el, 'blur', () => this.refreshRows());
    this.register(this.dnd.attach());
    // A file from the desktop that misses the rows and lands on the pane's header would otherwise
    // be opened by the browser in place of the app. Anywhere on the pane outside the tree means
    // the vault itself.
    this.registerDomEvent(this.containerEl, 'dragover', (evt) => {
      if (evt.defaultPrevented || !isFileDrag(evt)) return;
      evt.preventDefault();
      if (evt.dataTransfer) evt.dataTransfer.dropEffect = 'copy';
    });
    this.registerDomEvent(this.containerEl, 'drop', (evt) => {
      if (evt.defaultPrevented || !isFileDrag(evt) || !evt.dataTransfer) return;
      evt.preventDefault();
      void readDropped(evt.dataTransfer)
        .then((entries) => this.actions.upload(entries, this.app.vault.getRoot()))
        .catch((error: unknown) => console.error(error));
    });

    if (typeof ResizeObserver === 'function') {
      // Fires when the pane gets its size (a drawer opening, another tab chosen) and when it changes.
      const observer = new ResizeObserver(() => this.remeasure());
      observer.observe(el);
      this.register(() => observer.disconnect());
    }
    this.rebuild();
    if (this.autoReveal && this.activeFile) this.reveal(this.activeFile, { focus: false });
  }

  protected async onClose(): Promise<void> {
    if (this.rebuildFrame !== null) cancelAnimationFrame(this.rebuildFrame);
    if (this.renderFrame !== null) cancelAnimationFrame(this.renderFrame);
    this.rebuildFrame = null;
    this.renderFrame = null;
    this.storeUnfold();
  }

  /** Puts the keyboard into the tree. */
  setEphemeralState(state: unknown): void {
    if (state && typeof state === 'object' && (state as { focus?: unknown }).focus) this.filesEl.focus({ preventScroll: true });
  }

  onResize(): void {
    this.remeasure();
  }

  // -------------------------------------------------------------------------------------------
  // Header
  // -------------------------------------------------------------------------------------------

  private buildHeader(): void {
    const button = (icon: string, label: string, onClick: (evt: MouseEvent) => void): HTMLElement =>
      createClickableIcon(this.navButtonsEl, { icon, label, cls: 'nav-action-button', onClick });
    button('lucide-square-pen', t('nav.new-note'), () => void this.createNote(null));
    button('lucide-folder-plus', t('nav.new-folder'), () => void this.createFolder(null));
    this.sortButtonEl = button('lucide-arrow-up-narrow-wide', t('nav.sort'), (evt) => {
      showSortMenu(this, this.positionFor(evt, this.sortButtonEl));
    });
    this.autoRevealButtonEl = button('lucide-locate-fixed', t('nav.auto-reveal'), () => this.setAutoReveal(!this.autoReveal));
    this.collapseButtonEl = button('lucide-chevrons-down-up', t('nav.collapse-all'), () => this.toggleCollapseAll());
    this.updateHeader();
  }

  private updateHeader(): void {
    this.autoRevealButtonEl.toggleClass('is-active', this.autoReveal);
    this.autoRevealButtonEl.setAttribute('aria-pressed', String(this.autoReveal));
    const anyOpen = this.expanded.size > 0;
    const label = anyOpen ? t('nav.collapse-all') : t('nav.expand-all');
    if (this.collapseButtonEl.getAttribute('aria-label') !== label) {
      this.collapseButtonEl.setAttribute('aria-label', label);
      setIcon(this.collapseButtonEl, anyOpen ? 'lucide-chevrons-down-up' : 'lucide-chevrons-up-down');
    }
  }

  /** Where a menu opened from a button goes: under the button, also when a key pressed it. */
  private positionFor(evt: MouseEvent, el: HTMLElement): MenuPosition {
    if (evt.detail > 0 && (evt.clientX !== 0 || evt.clientY !== 0)) return evt;
    const rect = el.getBoundingClientRect();
    return { x: rect.left, y: rect.bottom + 4 };
  }

  setSortOrder(order: SortOrder): void {
    if (this.sortOrder === order) return;
    this.sortOrder = order;
    this.sorted.clear();
    asInternal(this.app).vault.setConfig(SORT_CONFIG_KEY, order);
    asInternal(this.app).workspace.requestSaveLayout();
    this.rebuild();
  }

  setAutoReveal(on: boolean): void {
    this.autoReveal = on;
    this.updateHeader();
    asInternal(this.app).workspace.requestSaveLayout();
    if (on && this.activeFile) this.reveal(this.activeFile, { focus: false });
  }

  private toggleCollapseAll(): void {
    if (this.expanded.size > 0) {
      this.expanded.clear();
    } else {
      for (const file of this.app.vault.getAllLoadedFiles()) if (file instanceof TFolder && file.path !== '/') this.expanded.add(file);
    }
    this.storeUnfold();
    this.updateHeader();
    this.rebuild();
  }

  // -------------------------------------------------------------------------------------------
  // Fold state
  // -------------------------------------------------------------------------------------------

  private loadUnfold(): void {
    const stored: unknown = asInternal(this.app).loadLocalStorage(UNFOLD_KEY);
    this.expanded.clear();
    if (!Array.isArray(stored)) return;
    for (const path of stored) {
      const folder = typeof path === 'string' ? this.app.vault.getAbstractFileByPath(path) : null;
      if (folder instanceof TFolder) this.expanded.add(folder);
    }
  }

  private storeUnfold(): void {
    const paths: string[] = [];
    for (const folder of this.expanded) if (!(folder as { deleted?: boolean }).deleted) paths.push(folder.path);
    asInternal(this.app).saveLocalStorage(UNFOLD_KEY, paths.length > 0 ? paths.sort() : null);
  }

  isExpanded(folder: O.TFolder): boolean {
    return this.expanded.has(folder);
  }

  /** Folds or unfolds one folder and keeps the row the user is on where it is. */
  setCollapsed(folder: O.TFolder, collapsed: boolean): void {
    if (this.expanded.has(folder) !== collapsed) return;
    if (collapsed) {
      this.expanded.delete(folder);
      // A row that is now hidden cannot keep the keyboard or stay selected.
      const inside = (file: O.TAbstractFile | null): boolean => !!file && file.path.startsWith(`${folder.path}/`);
      if (inside(this.focused)) this.focused = folder;
      if (inside(this.anchor)) this.anchor = folder;
      for (const file of [...this.selection]) if (inside(file)) this.selection.delete(file);
    } else {
      this.expanded.add(folder);
    }
    this.storeUnfold();
    this.updateHeader();
    this.rebuild();
  }

  expand(folder: O.TFolder): void {
    this.setCollapsed(folder, false);
  }

  // -------------------------------------------------------------------------------------------
  // Items
  // -------------------------------------------------------------------------------------------

  /** Whether the tree shows the entry at all. */
  private accepts = (file: O.TAbstractFile): boolean => {
    if (file instanceof TFolder) return true;
    const app = asInternal(this.app);
    if (app.vault.getConfig('showUnsupportedFiles') === true) return true;
    return app.viewRegistry.isExtensionRegistered((file as O.TFile).extension);
  };

  itemOf(file: O.TAbstractFile): ExplorerItem {
    let item = this.items.get(file);
    if (!item) {
      item = file instanceof TFolder ? new FolderItem(file, (folder, collapsed) => this.setCollapsed(folder, collapsed)) : new FileItem(file as O.TFile);
      this.items.set(file, item);
    }
    return item;
  }

  itemAt(target: EventTarget | null): ExplorerItem | null {
    if (!(target instanceof Element)) return null;
    const row = target.closest('.tree-item-self');
    if (!row || !this.filesEl.contains(row)) return null;
    const path = row.getAttribute('data-path');
    const file = path === null ? null : this.app.vault.getAbstractFileByPath(path);
    return file ? (this.items.get(file) ?? null) : null;
  }

  private forget(file: O.TAbstractFile): void {
    const item = this.items.get(file);
    if (item && this.rename.item === item) void this.rename.finish('escape');
    this.items.delete(file);
    this.selection.delete(file);
    if (file instanceof TFolder) this.expanded.delete(file);
    if (this.focused === file) this.focused = null;
    if (this.anchor === file) this.anchor = null;
    if (this.activeFile === file) this.activeFile = null;
    if (this.openAfterRename === file) this.openAfterRename = null;
  }

  private createFileItemsProxy(): Record<string, ExplorerItem> {
    const lookup = (key: string | symbol): ExplorerItem | undefined => {
      if (typeof key !== 'string') return undefined;
      const file = this.app.vault.getAbstractFileByPath(key);
      if (!file || file.path === '/' || !this.accepts(file)) return undefined;
      return this.itemOf(file);
    };
    return new Proxy({} as Record<string, ExplorerItem>, {
      get: (_target, key) => lookup(key),
      has: (_target, key) => lookup(key) !== undefined,
      ownKeys: () =>
        this.app.vault
          .getAllLoadedFiles()
          .filter((file) => file.path !== '/' && this.accepts(file))
          .map((file) => file.path),
      getOwnPropertyDescriptor: (_target, key) => {
        const value = lookup(key);
        return value ? { value, enumerable: true, configurable: true, writable: false } : undefined;
      },
    });
  }

  // -------------------------------------------------------------------------------------------
  // Layout and rendering
  // -------------------------------------------------------------------------------------------

  private onTreeChanged(): void {
    this.sorted.clear();
    this.requestRebuild();
  }

  private requestRebuild(): void {
    if (this.rebuildFrame !== null) return;
    this.rebuildFrame = requestAnimationFrame(() => {
      this.rebuildFrame = null;
      this.rebuild();
    });
  }

  private requestRender(): void {
    if (this.renderFrame !== null || this.rebuildFrame !== null) return;
    this.renderFrame = requestAnimationFrame(() => {
      this.renderFrame = null;
      this.render();
    });
  }

  /** Recomputes which rows exist, then draws. */
  rebuild(): void {
    if (this.rebuildFrame !== null) {
      cancelAnimationFrame(this.rebuildFrame);
      this.rebuildFrame = null;
    }
    this.layout = TreeLayout.build(this.app.vault.getRoot(), {
      compare: comparator(this.sortOrder),
      isExpanded: (folder) => this.expanded.has(folder),
      accept: this.accepts,
      sorted: this.sorted,
    });
    this.render();
  }

  private get rowHeight(): number {
    return this.rowPx > 0 ? this.rowPx : FALLBACK_ROW_PX;
  }

  /** Top of the first row inside the scrolled content. */
  private treeOffset(): number {
    const tree = this.treeEl.getBoundingClientRect();
    const files = this.filesEl.getBoundingClientRect();
    return tree.top - files.top + this.filesEl.scrollTop - this.filesEl.clientTop;
  }

  /** Draws the rows around the viewport. */
  private render(): void {
    const layout = this.layout;
    const rowPx = this.rowHeight;
    const viewport = this.filesEl.clientHeight || FALLBACK_VIEWPORT_PX;
    const top = this.filesEl.scrollTop - this.treeOffset();
    const from = Math.max(0, Math.floor(top / rowPx) - OVERSCAN_ROWS);
    const to = Math.min(layout.length, Math.ceil((top + viewport) / rowPx) + OVERSCAN_ROWS);

    // A name being edited in a row that is about to leave the screen is settled first.
    const editing = this.rename.item;
    if (editing) {
      const index = layout.indexOf(editing.file);
      if (index < from || index >= to) void this.rename.finish('blur');
    }

    this.rendered.clear();
    const root = layout.folders.get(this.app.vault.getRoot());
    if (root) this.renderFolder(root, this.treeEl, this.sizerEl, from, to);
    else syncChildren(this.treeEl, this.sizerEl, []);

    const empty = layout.length === 0;
    if (empty !== this.emptyShown) {
      this.emptyShown = empty;
      this.emptyEl.toggle(empty);
    }
    const focusedItem = this.focused ? this.items.get(this.focused) : null;
    if (focusedItem && this.rendered.has(focusedItem)) this.filesEl.setAttribute('aria-activedescendant', focusedItem.selfEl.id);
    else this.filesEl.removeAttribute('aria-activedescendant');

    if (this.rowPx === 0 && this.measure()) this.render();
  }

  private renderFolder(entry: FolderLayout, containerEl: HTMLElement, sizerEl: HTMLElement, from: number, to: number): void {
    const layout = this.layout;
    const rowPx = this.rowHeight;
    const [first, last] = layout.childRange(entry, from, to);
    const wanted: HTMLElement[] = [];
    for (let i = first; i < last; i++) {
      const file = entry.children[i] as O.TAbstractFile;
      const item = this.itemOf(file);
      item.sync(this.rowState(file, entry.depth));
      if (item instanceof FolderItem) {
        const sub = layout.folders.get(file as O.TFolder);
        item.showCollapsed(!sub);
        if (sub) {
          this.renderFolder(sub, item.childrenEl, item.sizerEl, from, to);
        } else if (item.childrenEl.childElementCount > 1) {
          syncChildren(item.childrenEl, item.sizerEl, []);
          item.sizerEl.style.height = '';
          item.childrenEl.style.minHeight = '';
        }
      }
      this.rendered.add(item);
      wanted.push(item.el);
    }
    const skipped = (first < last ? (entry.tops[first] as number) : entry.end) - entry.start;
    setPx(sizerEl, 'height', skipped * rowPx);
    setPx(containerEl, 'minHeight', (entry.end - entry.start) * rowPx);
    syncChildren(containerEl, sizerEl, wanted);
  }

  private rowState(file: O.TAbstractFile, depth: number): RowState {
    return {
      depth,
      active: file === this.activeFile,
      selected: this.selection.has(file),
      focused: file === this.focused && this.showsFocus(),
      draggable: !Platform.isPhone,
      indent: depth === 0 || this.basePadding === '' ? null : [`calc(var(--hd-nav-indent, 0px) * ${-depth})`, `calc(${this.basePadding} + var(--hd-nav-indent, 0px) * ${depth})`],
    };
  }

  private showsFocus(): boolean {
    return this.keyboardMode && this.filesEl.ownerDocument.activeElement === this.filesEl;
  }

  /** Re-applies selection, focus and active state to the rows on screen. */
  private refreshRows(): void {
    for (const item of this.rendered) item.sync(this.rowState(item.file, this.layout.depths[this.layout.indexOf(item.file)] ?? 0));
    const focusedItem = this.focused ? this.items.get(this.focused) : null;
    if (focusedItem && this.rendered.has(focusedItem)) this.filesEl.setAttribute('aria-activedescendant', focusedItem.selfEl.id);
    else this.filesEl.removeAttribute('aria-activedescendant');
  }

  /** Reads the row pitch and the row padding from a row on screen. Returns whether either changed. */
  private measure(): boolean {
    let probe: ExplorerItem | null = null;
    let shallow: ExplorerItem | null = null;
    for (const item of this.rendered) {
      // The row whose name is being edited may wrap and is then taller than the others.
      if (item.renaming) continue;
      probe ??= item;
      if ((this.layout.depths[this.layout.indexOf(item.file)] ?? 1) === 0) {
        shallow = item;
        break;
      }
    }
    if (!probe) return false;
    const height = probe.selfEl.getBoundingClientRect().height;
    if (!(height > 0)) return false;
    let changed = false;
    if (Math.abs(height - this.rowPx) > 0.01) {
      this.rowPx = height;
      changed = true;
    }
    if (shallow) {
      const padding = getComputedStyle(shallow.selfEl).paddingInlineStart;
      if (padding && padding !== this.basePadding) {
        this.basePadding = padding;
        changed = true;
      }
    }
    return changed;
  }

  /** After anything that can change the size of a row or of the pane. */
  private remeasure(): void {
    if (this.measure()) this.render();
    else this.requestRender();
  }

  // -------------------------------------------------------------------------------------------
  // Active file, reveal
  // -------------------------------------------------------------------------------------------

  private onActiveFileChanged(): void {
    const file = this.app.workspace.getActiveFile();
    if (file === this.activeFile) return;
    this.activeFile = file;
    if (file && this.autoReveal) this.reveal(file, { focus: false });
    else this.refreshRows();
  }

  /**
   * Unfolds the way to `file`, scrolls it into view and puts the keyboard cursor on it. A folder
   * (or a file that is not the open one) is also selected, so it can be seen.
   */
  reveal(file: O.TAbstractFile, options: { focus?: boolean; select?: boolean } = {}): void {
    if (file.path === '/') return;
    let changed = false;
    for (let parent = file.parent; parent && parent.path !== '/'; parent = parent.parent) {
      if (!this.expanded.has(parent)) {
        this.expanded.add(parent);
        changed = true;
      }
    }
    if (changed) {
      this.storeUnfold();
      this.updateHeader();
    }
    this.focused = file;
    this.anchor = file;
    if (options.select ?? file !== this.activeFile) {
      this.selection.clear();
      this.selection.add(file);
    }
    this.rebuild();
    this.scrollToRow(this.layout.indexOf(file), 'center');
    if (options.focus) {
      this.keyboardMode = true;
      this.filesEl.focus({ preventScroll: true });
      this.refreshRows();
    }
  }

  /** Scrolls so that the row is on screen. `nearest` moves as little as possible. */
  private scrollToRow(index: number, how: 'nearest' | 'center'): void {
    if (index < 0) return;
    const el = this.filesEl;
    const viewport = el.clientHeight;
    if (viewport <= 0) return;
    const rowPx = this.rowHeight;
    const top = this.treeOffset() + index * rowPx;
    const bottom = top + rowPx;
    const before = el.scrollTop;
    if (top >= before && bottom <= before + viewport) return;
    if (how === 'center') el.scrollTop = Math.max(0, top - (viewport - rowPx) / 2);
    else if (top < before) el.scrollTop = Math.max(0, top - rowPx / 2);
    else el.scrollTop = bottom - viewport + rowPx / 2;
    if (el.scrollTop !== before) this.render();
  }

  // -------------------------------------------------------------------------------------------
  // Opening
  // -------------------------------------------------------------------------------------------

  async openFile(file: O.TFile, pane: ReturnType<typeof Keymap.isModEvent> = false, how?: Pick<O.OpenViewState, 'state' | 'eState'>): Promise<void> {
    const app = asInternal(this.app);
    if (!app.viewRegistry.getTypeByExtension(file.extension)) {
      new Notice(t('notice.no-view', { ext: file.extension }));
      return;
    }
    const leaf = app.workspace.getLeaf(pane);
    await leaf.openFile(file, { active: true, ...how });
  }

  /**
   * A note that was just made is there to be written in: it opens for editing whatever mode the tab
   * was in, with the caret in it, also on a phone (where opening a note normally leaves the
   * keyboard down).
   */
  private openNewNote(file: O.TFile): void {
    void this.openFile(file, false, { state: { mode: 'source' }, eState: { focus: true, focusOnMobile: true } });
  }

  // -------------------------------------------------------------------------------------------
  // Pointer
  // -------------------------------------------------------------------------------------------

  private onClick(evt: MouseEvent): void {
    // The release of a held finger is not a tap on the row.
    if (this.longPress?.fired) {
      evt.preventDefault();
      return;
    }
    if (this.rename.owns(evt.target)) return;
    const item = this.itemAt(evt.target);
    if (!item) {
      if (evt.target === this.filesEl || evt.target === this.treeEl) this.clearSelection();
      return;
    }
    const file = item.file;
    const mod = Keymap.isModifier(evt, 'Mod');
    if (evt.shiftKey && !mod) {
      this.selectRange(file);
      return;
    }
    // Alt-click builds a selection. Mod-click opens a new tab, except while a selection is being
    // built: there it adds or removes the row, as it does in a file manager.
    if ((evt.altKey && !mod) || (mod && !evt.altKey && !evt.shiftKey && this.selection.size > 0)) {
      this.toggleSelected(file);
      return;
    }
    this.selection.clear();
    this.focused = file;
    this.anchor = file;
    if (file instanceof TFolder) {
      this.setCollapsed(file, this.expanded.has(file));
    } else {
      this.refreshRows();
      void this.openFile(file as O.TFile, Keymap.isModEvent(evt));
    }
  }

  private onAuxClick(evt: MouseEvent): void {
    if (evt.button !== 1) return;
    const file = this.itemAt(evt.target)?.file;
    if (!(file instanceof TFile) || this.rename.owns(evt.target)) return;
    evt.preventDefault();
    void this.openFile(file, 'tab');
  }

  private onPointerDown(): void {
    if (this.keyboardMode) {
      this.keyboardMode = false;
      this.refreshRows();
    }
  }

  /**
   * Phones show the keyboard only for a focus that happens inside the tap itself. Creating a file
   * takes a round trip first, so the tap focuses a stand-in field at once and the real name field
   * takes the focus (and the keyboard that is already up) from it when the row exists.
   */
  private holdKeyboard(): () => void {
    if (this.lastPointerType === 'mouse') return () => {};
    const input = this.containerEl.createEl('input', { cls: 'file-explorer-keyboard-holder', attr: { type: 'text', 'aria-hidden': 'true', tabindex: '-1', autocapitalize: 'off' } });
    input.focus({ preventScroll: true });
    return () => input.remove();
  }

  private onContextMenu(evt: MouseEvent): void {
    if (this.rename.owns(evt.target)) return;
    evt.preventDefault();
    // A long press that already opened the menu is followed by this event on some systems.
    if (this.longPress?.claimContextMenu()) return;
    const item = this.itemAt(evt.target);
    if (item) {
      this.openMenuFor(item.file, evt);
      return;
    }
    // The menu key: the event comes from the tree itself, the row meant is the one the keyboard is on.
    const focusedItem = this.focused && this.keyboardMode ? this.items.get(this.focused) : null;
    if (focusedItem && this.rendered.has(focusedItem) && evt.target === this.filesEl) {
      const rect = focusedItem.selfEl.getBoundingClientRect();
      this.openMenuFor(focusedItem.file, { x: rect.left + 24, y: rect.bottom });
      return;
    }
    showRootMenu(this, evt);
  }

  /** The menu of a row: of the whole selection when the row is part of one. */
  openMenuFor(file: O.TAbstractFile, position: MenuPosition): void {
    if (this.selection.size > 1 && this.selection.has(file)) {
      showFilesMenu(this, this.selectedFiles(), position);
      return;
    }
    if (this.selection.size > 0 && !this.selection.has(file)) this.selection.clear();
    this.focused = file;
    this.anchor = file;
    this.refreshRows();
    showFileMenu(this, file, position);
  }

  // -------------------------------------------------------------------------------------------
  // Selection
  // -------------------------------------------------------------------------------------------

  /** The selected entries in display order. */
  selectedFiles(): O.TAbstractFile[] {
    return this.layout.rows.filter((file) => this.selection.has(file));
  }

  /** What an action on `file` applies to: the selection when the row is part of it. */
  dragSet(file: O.TAbstractFile): O.TAbstractFile[] {
    if (this.selection.size > 1 && this.selection.has(file)) return topLevelOnly(this.selectedFiles());
    return [file];
  }

  private clearSelection(): void {
    if (this.selection.size === 0) return;
    this.selection.clear();
    this.refreshRows();
  }

  private toggleSelected(file: O.TAbstractFile): void {
    // The first Alt-click starts from the row that was current, like a second click would in a list.
    if (this.selection.size === 0 && this.focused && this.focused !== file && this.layout.indexOf(this.focused) !== -1 && this.keyboardMode) {
      this.selection.add(this.focused);
    }
    if (this.selection.has(file)) this.selection.delete(file);
    else this.selection.add(file);
    this.focused = file;
    this.anchor = file;
    this.refreshRows();
  }

  private selectRange(to: O.TAbstractFile): void {
    const layout = this.layout;
    let from = layout.indexOf(this.anchor);
    if (from === -1) from = layout.indexOf(this.activeFile);
    const end = layout.indexOf(to);
    if (end === -1) return;
    if (from === -1) from = end;
    this.selection = new Set(layout.between(from, end));
    this.anchor = layout.at(from);
    this.focused = to;
    this.refreshRows();
  }

  // -------------------------------------------------------------------------------------------
  // Keyboard
  // -------------------------------------------------------------------------------------------

  private onFocus(): void {
    let fromKeyboard = false;
    try {
      fromKeyboard = this.filesEl.matches(':focus-visible');
    } catch {
      fromKeyboard = false;
    }
    if (fromKeyboard) this.keyboardMode = true;
    if (this.keyboardMode && (!this.focused || this.layout.indexOf(this.focused) === -1)) {
      this.focused = this.activeFile && this.layout.indexOf(this.activeFile) !== -1 ? this.activeFile : this.layout.at(0);
    }
    this.refreshRows();
  }

  private registerKeys(): void {
    const scope = this.scope as Scope;
    // A handler that returns `false` had nothing to do: the key goes on to whoever else wants it.
    type Handler = (evt: KeyboardEvent) => void | boolean;
    const key = (modifiers: Array<'Mod' | 'Shift' | 'Alt' | 'Ctrl' | 'Meta'>, name: string, run: Handler): void => {
      scope.register(modifiers, name, (evt) => {
        // Only keys pressed in the tree itself are commands; in the name field they are text.
        if (evt.target !== this.filesEl) return undefined;
        if (run(evt) === false) return undefined;
        this.keyboardMode = true;
        return false;
      });
    };
    key([], 'ArrowDown', () => this.moveFocus(1, false));
    key([], 'ArrowUp', () => this.moveFocus(-1, false));
    key(['Shift'], 'ArrowDown', () => this.moveFocus(1, true));
    key(['Shift'], 'ArrowUp', () => this.moveFocus(-1, true));
    key([], 'Home', () => this.focusRow(0, false));
    key([], 'End', () => this.focusRow(this.layout.length - 1, false));
    key([], 'PageDown', () => this.moveFocus(this.pageRows(), false));
    key([], 'PageUp', () => this.moveFocus(-this.pageRows(), false));
    key([], 'ArrowRight', () => this.arrowSideways(true));
    key([], 'ArrowLeft', () => this.arrowSideways(false));
    key([], 'Enter', (evt) => this.activateFocused(evt));
    key(['Mod'], 'Enter', (evt) => this.activateFocused(evt));
    key(['Mod', 'Alt'], 'Enter', (evt) => this.activateFocused(evt));
    key([], ' ', (evt) => this.activateFocused(evt));
    key([], 'F2', () => this.renameFocused());
    key([], 'Delete', () => this.deleteFocused());
    key(['Mod'], 'Backspace', () => this.deleteFocused());
    // Escape clears a selection; with none it is left alone, so it can still close the drawer.
    key([], 'Escape', () => {
      if (this.selection.size === 0) return false;
      this.clearSelection();
      return true;
    });
    key(['Mod'], 'a', () => {
      this.selection = new Set(this.layout.rows);
      this.refreshRows();
    });
    // While a name is edited, F2 must not reach the command that edits the tab title.
    scope.register([], 'F2', (evt) => (this.rename.owns(evt.target) ? false : undefined));
  }

  private pageRows(): number {
    return Math.max(1, Math.floor((this.filesEl.clientHeight || FALLBACK_VIEWPORT_PX) / this.rowHeight) - 1);
  }

  private currentIndex(): number {
    let index = this.layout.indexOf(this.focused);
    if (index === -1) index = this.layout.indexOf(this.activeFile);
    return index;
  }

  private moveFocus(delta: number, extend: boolean): void {
    const current = this.currentIndex();
    if (current === -1) {
      this.focusRow(delta > 0 ? 0 : this.layout.length - 1, false);
      return;
    }
    this.focusRow(Math.max(0, Math.min(this.layout.length - 1, current + delta)), extend);
  }

  private focusRow(index: number, extend: boolean): void {
    const file = this.layout.at(index);
    if (!file) return;
    if (extend) {
      const from = this.layout.indexOf(this.anchor);
      this.selection = new Set(this.layout.between(from === -1 ? index : from, index));
      if (from === -1) this.anchor = file;
    } else {
      this.selection.clear();
      this.anchor = file;
    }
    this.focused = file;
    this.scrollToRow(index, 'nearest');
    this.render();
  }

  private arrowSideways(forward: boolean): void {
    const file = this.focused;
    if (!file || this.layout.indexOf(file) === -1) {
      this.moveFocus(forward ? 1 : -1, false);
      return;
    }
    // The arrow that points away from the reading direction's start opens; in right-to-left text that is the left one.
    const rtl = getComputedStyle(this.filesEl).direction === 'rtl';
    const opens = forward !== rtl;
    if (file instanceof TFolder) {
      const open = this.expanded.has(file);
      if (opens && !open) return this.setCollapsed(file, false);
      if (opens && open) return this.moveFocus(1, false);
      if (!opens && open) return this.setCollapsed(file, true);
    }
    if (!opens && file.parent && file.parent.path !== '/') this.focusRow(this.layout.indexOf(file.parent), false);
  }

  private activateFocused(evt: KeyboardEvent): void {
    const file = this.focused;
    if (!file || this.layout.indexOf(file) === -1) return;
    if (file instanceof TFolder) this.setCollapsed(file, this.expanded.has(file));
    else void this.openFile(file as O.TFile, Keymap.isModEvent(evt));
  }

  private renameFocused(): void {
    const file = this.focused;
    if (file && this.layout.indexOf(file) !== -1) this.startRename(file);
  }

  private deleteFocused(): void {
    const file = this.focused;
    const targets = this.selection.size > 0 ? this.selectedFiles() : file && this.layout.indexOf(file) !== -1 ? [file] : [];
    if (targets.length > 0) void this.deleteFiles(targets);
  }

  // -------------------------------------------------------------------------------------------
  // Actions on rows
  // -------------------------------------------------------------------------------------------

  /** Starts editing the name of `file` in its row. */
  startRename(file: O.TAbstractFile): void {
    this.reveal(file, { select: false });
    const item = this.items.get(file);
    if (!item || !this.rendered.has(item)) return;
    this.rename.start(item);
  }

  private onRenameDone(item: ExplorerItem, how: 'enter' | 'blur' | 'escape', renamed: boolean): void {
    const file = item.file;
    const open = this.openAfterRename === file ? (file as O.TFile) : null;
    this.openAfterRename = null;
    if ((file as { deleted?: boolean }).deleted) return;
    if (renamed) {
      // A new name sorts the row somewhere else; the tree goes with it.
      this.rebuild();
      this.focused = file;
      this.anchor = file;
      this.scrollToRow(this.layout.indexOf(file), 'nearest');
    }
    if (open) {
      // The new note opens once its name is settled with a key. Leaving the field with the pointer
      // means the user went somewhere else; opening the note then would undo what they just chose.
      if (how !== 'blur') this.openNewNote(open);
      return;
    }
    if (how !== 'blur') {
      this.keyboardMode = true;
      this.filesEl.focus({ preventScroll: true });
      this.refreshRows();
    }
  }

  /** A new note next to `near` (or where new notes go), named in place, then opened. */
  async createNote(near: O.TAbstractFile | null): Promise<void> {
    // One at a time: a second press while the first note is still being made would start a second
    // edit before the first row exists.
    if (this.creating) return;
    this.creating = true;
    const folder = this.actions.folderFor(near);
    const release = this.holdKeyboard();
    let file: O.TFile | null;
    try {
      file = await this.actions.createNote(folder);
    } finally {
      this.creating = false;
    }
    if (!file) return release();
    this.openAfterRename = file;
    this.startRename(file);
    release();
    // The row could not be shown (the pane is not on screen): open the note right away.
    if (this.rename.item?.file !== file) {
      this.openAfterRename = null;
      this.openNewNote(file);
    }
  }

  /** A new folder next to `near`, named in place. */
  async createFolder(near: O.TAbstractFile | null): Promise<void> {
    if (this.creating) return;
    this.creating = true;
    const parent = this.actions.folderFor(near);
    const release = this.holdKeyboard();
    let folder: O.TFolder | null;
    try {
      folder = await this.actions.createFolder(parent);
    } finally {
      this.creating = false;
    }
    if (folder) this.startRename(folder);
    release();
  }

  async deleteFiles(files: O.TAbstractFile[]): Promise<void> {
    const fromKeyboard = this.keyboardMode && this.filesEl.ownerDocument.activeElement === this.filesEl;
    const neighbour = this.neighbourAfterRemoval(files);
    const deleted = await this.actions.delete(files);
    if (!deleted) return;
    // The keyboard stays where the deleted rows were, also when the tab of a deleted note closed
    // and took the focus with it.
    this.rebuild();
    const next = neighbour && this.layout.indexOf(neighbour) !== -1 ? neighbour : this.layout.at(0);
    this.focused = next;
    this.anchor = next;
    this.selection.clear();
    if (fromKeyboard) {
      this.keyboardMode = true;
      this.filesEl.focus({ preventScroll: true });
    }
    this.refreshRows();
    this.scrollToRow(this.layout.indexOf(next), 'nearest');
  }

  /**
   * The row the keyboard goes to once `files` are gone: the next row of the same folder that stays,
   * else the one before, else the folder itself.
   */
  private neighbourAfterRemoval(files: O.TAbstractFile[]): O.TAbstractFile | null {
    const first = files[0];
    if (!first) return null;
    const going = new Set(files);
    const parent = first.parent;
    const siblings = (parent && this.layout.folders.get(parent)?.children) || [];
    const at = siblings.indexOf(first);
    for (let i = at + 1; i < siblings.length; i++) if (!going.has(siblings[i] as O.TAbstractFile)) return siblings[i] as O.TAbstractFile;
    for (let i = at - 1; i >= 0; i--) if (!going.has(siblings[i] as O.TAbstractFile)) return siblings[i] as O.TAbstractFile;
    return parent && parent.path !== '/' ? parent : null;
  }

  async duplicate(file: O.TAbstractFile): Promise<void> {
    const copy = await this.actions.duplicate(file);
    if (copy) this.reveal(copy);
  }

  /** Asks for a destination folder and moves the items there. */
  promptMove(files: O.TAbstractFile[]): void {
    const targets = topLevelOnly(files);
    if (targets.length === 0) return;
    new MoveModal(this.app, targets, (folder) => {
      void this.actions.move(targets, folder).then(() => {
        const first = targets[0];
        if (first && !(first as { deleted?: boolean }).deleted) this.reveal(first, { select: targets.length === 1 ? undefined : false });
      });
    }).open();
  }

  canDrag(): boolean {
    return !this.rename.active && this.lastPointerType !== 'touch';
  }

  /** A context menu at a place; kept here so every menu of the pane opens the same way. */
  showMenu(menu: Menu, position: MenuPosition): void {
    if (position instanceof MouseEvent) menu.showAtMouseEvent(position);
    else menu.showAtPosition(position);
  }
}

/** Whether a drag carries files from outside the app. */
function isFileDrag(evt: DragEvent): boolean {
  return !!evt.dataTransfer && Array.from(evt.dataTransfer.types).includes('Files');
}

function setPx(el: HTMLElement, property: 'height' | 'minHeight', value: number): void {
  const text = value > 0 ? `${Math.round(value * 100) / 100}px` : '';
  if (el.style[property] !== text) el.style[property] = text;
}
