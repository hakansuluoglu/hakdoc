// The bookmarks pane (design/compat/dom-and-css.md §4.4): `.nav-header`, then the tree of
// `.tree-item > .tree-item-self.bookmark` rows directly in `.view-content > div`. Groups nest.
// Rows are reordered by dragging (a line shows where the row will land, a group lights up when the
// row will go into it), by Alt+arrow keys, and from the row menu on touch.
import { FuzzySuggestModal, ItemView, Keymap, Menu, Platform, Scope, TFile, TFolder, getIcon, setIcon } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import { confirm, createClickableIcon, prompt } from '@obsidian/ui/widgets';
import type * as O from 'obsidian';
import { LongPress } from '../file-explorer/touch';
import type { BookmarksPlugin } from './index';
import { contains, dataPath, displayTitle, iconOf, isGroup, locate, walk, type BookmarkGroup, type BookmarkItem } from './store';
import { t } from './strings';

export const BOOKMARKS_VIEW_TYPE = 'bookmarks';

type MenuPosition = MouseEvent | { x: number; y: number };

let labelCount = 0;

/** Where a dragged row would land. */
interface DropPlace {
  parent: BookmarkGroup | null;
  index: number;
  /** The group that takes the row when it is dropped onto a group row. */
  into: BookmarkGroup | null;
  /** The row the line is drawn at, and on which side of it. */
  line: { el: HTMLElement; after: boolean } | null;
}

interface DragManagerLike {
  draggable: { type: string; file?: O.TAbstractFile; files?: O.TAbstractFile[] } | null;
  dragLink(evt: DragEvent, linktext: string, sourcePath?: string, title?: string): unknown;
  onDragStart(evt: DragEvent, draggable: unknown): void;
}

export class BookmarksView extends ItemView {
  plugin: BookmarksPlugin;
  /** `div.nav-header`, the first child of the pane. */
  navHeaderEl: HTMLElement;
  navButtonsEl: HTMLElement;
  /** The wrapper `div` the rows sit in. */
  treeEl: HTMLElement;
  emptyEl: HTMLElement;
  private rows = new Map<BookmarkItem, HTMLElement>();
  private itemOfRow = new WeakMap<Element, BookmarkItem>();
  private bookmarkButtonEl!: HTMLElement;
  private collapseButtonEl!: HTMLElement;
  private indicatorEl: HTMLElement;
  private dragging: BookmarkItem | null = null;
  private place: DropPlace | null = null;
  private dropTargetEl: HTMLElement | null = null;
  private longPress: LongPress<BookmarkItem> | null = null;
  /** The item whose row has the keyboard; restored after a redraw. */
  private current: BookmarkItem | null = null;

  constructor(leaf: O.WorkspaceLeaf, plugin: BookmarksPlugin) {
    super(leaf);
    this.plugin = plugin;
    this.icon = 'lucide-bookmark';
    this.navigation = false;
    this.navHeaderEl = createDiv('nav-header');
    this.containerEl.prepend(this.navHeaderEl);
    this.navButtonsEl = this.navHeaderEl.createDiv('nav-buttons-container');
    this.contentEl.addClass('node-insert-event');
    // Named through a hidden element: an `aria-label` here would show as a tooltip over the whole pane.
    const labelId = `bookmarks-label-${++labelCount}`;
    this.navHeaderEl.createSpan({ text: t('tree.label'), attr: { id: labelId, hidden: '' } });
    this.treeEl = this.contentEl.createDiv({ attr: { role: 'tree', 'aria-labelledby': labelId } });
    this.emptyEl = this.contentEl.createDiv({ cls: ['pane-empty', 'bookmarks-pane-empty'] });
    this.emptyEl.createDiv({ text: t('empty.title') });
    this.emptyEl.createDiv({ cls: 'u-muted', text: t('empty.hint') });
    this.indicatorEl = createDiv('bookmarks-drop-indicator');
    this.scope = new Scope(this.app.scope);
    this.buildHeader();
    this.registerKeys();
  }

  getViewType(): string {
    return BOOKMARKS_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t('view.title');
  }

  getState(): Record<string, unknown> {
    return { showSearch: false, searchQuery: '' };
  }

  protected async onOpen(): Promise<void> {
    const workspace = this.app.workspace;
    const follow = (): void => this.updateActive();
    this.registerEvent(workspace.on('file-open', follow));
    this.registerEvent(workspace.on('active-leaf-change', follow));

    const el = this.contentEl;
    this.registerDomEvent(el, 'click', (evt) => this.onClick(evt));
    this.registerDomEvent(el, 'auxclick', (evt) => {
      const item = this.itemAt(evt.target);
      if (evt.button !== 1 || !item || isGroup(item)) return;
      evt.preventDefault();
      this.plugin.openBookmark(item, 'tab', evt);
    });
    this.registerDomEvent(el, 'mousedown', (evt) => {
      if (evt.button === 1) evt.preventDefault();
    });
    this.registerDomEvent(el, 'contextmenu', (evt) => {
      evt.preventDefault();
      if (this.longPress?.claimContextMenu()) return;
      const item = this.itemAt(evt.target);
      if (item) this.showItemMenu(item, evt.clientX === 0 && evt.clientY === 0 ? this.below(this.rows.get(item)) : evt);
      else this.showPaneMenu(evt);
    });
    this.registerDomEvent(el, 'focusin', (evt) => {
      const item = this.itemAt(evt.target);
      if (item) this.setCurrent(item);
    });
    const longPress = new LongPress<BookmarkItem>(
      el,
      (target) => this.itemAt(target),
      (item, position) => this.showItemMenu(item, position),
    );
    this.longPress = longPress;
    this.register(() => longPress.destroy());
    this.registerDomEvent(el, 'dragstart', (evt) => this.onDragStart(evt));
    this.registerDomEvent(el, 'dragover', (evt) => this.onDragOver(evt));
    this.registerDomEvent(el, 'dragleave', (evt) => {
      if (!(evt.relatedTarget instanceof Node) || !el.contains(evt.relatedTarget)) this.clearDrop();
    });
    this.registerDomEvent(el, 'drop', (evt) => this.onDrop(evt));
    this.registerDomEvent(el, 'dragend', () => {
      this.dragging = null;
      this.clearDrop();
    });
    this.refresh();
  }

  // -------------------------------------------------------------------------------------------
  // Header
  // -------------------------------------------------------------------------------------------

  private buildHeader(): void {
    const button = (icon: string, label: string, onClick: (evt: MouseEvent) => void): HTMLElement =>
      createClickableIcon(this.navButtonsEl, { icon, label, cls: 'nav-action-button', onClick });
    this.bookmarkButtonEl = button('lucide-bookmark-plus', t('nav.bookmark-active'), () => {
      const file = this.app.workspace.getActiveFile();
      if (file) this.plugin.toggleFile(file);
    });
    button('lucide-folder-plus', t('nav.new-group'), () => void this.newGroup(null));
    this.collapseButtonEl = button('lucide-chevrons-down-up', t('nav.collapse-all'), () => this.toggleAll());
  }

  private updateHeader(): void {
    const file = this.app.workspace.getActiveFile();
    const bookmarked = !!file && !!this.plugin.bookmarkOf(file);
    const label = t(bookmarked ? 'nav.unbookmark-active' : 'nav.bookmark-active');
    if (this.bookmarkButtonEl.getAttribute('aria-label') !== label) {
      this.bookmarkButtonEl.setAttribute('aria-label', label);
      setIcon(this.bookmarkButtonEl, bookmarked ? 'lucide-bookmark-check' : 'lucide-bookmark-plus');
    }
    this.bookmarkButtonEl.toggleClass('is-active', bookmarked);
    this.bookmarkButtonEl.setAttribute('aria-pressed', String(bookmarked));
    this.bookmarkButtonEl.setAttribute('aria-disabled', String(!file));

    let groups = 0;
    let open = 0;
    walk(this.plugin.items, (item) => {
      if (!isGroup(item)) return;
      groups++;
      if (!this.plugin.folded.has(item)) open++;
    });
    const collapse = open > 0 || groups === 0;
    const collapseLabel = t(collapse ? 'nav.collapse-all' : 'nav.expand-all');
    if (this.collapseButtonEl.getAttribute('aria-label') !== collapseLabel) {
      this.collapseButtonEl.setAttribute('aria-label', collapseLabel);
      setIcon(this.collapseButtonEl, collapse ? 'lucide-chevrons-down-up' : 'lucide-chevrons-up-down');
    }
    this.collapseButtonEl.setAttribute('aria-disabled', String(groups === 0));
  }

  private toggleAll(): void {
    const groups: BookmarkItem[] = [];
    walk(this.plugin.items, (item) => {
      if (isGroup(item)) groups.push(item);
    });
    const fold = groups.some((group) => !this.plugin.folded.has(group));
    for (const group of groups) {
      if (fold) this.plugin.folded.add(group);
      else this.plugin.folded.delete(group);
    }
    const first = groups[0];
    // One call writes the fold state and redraws.
    if (first) this.plugin.setFolded(first, fold);
  }

  // -------------------------------------------------------------------------------------------
  // Rows
  // -------------------------------------------------------------------------------------------

  /** Redraws the tree from the plugin's list. The scroll position and the keyboard row are kept. */
  refresh(): void {
    const hadFocus = this.contentEl.contains(this.contentEl.ownerDocument.activeElement);
    const scrollTop = this.contentEl.scrollTop;
    this.rows.clear();
    this.treeEl.empty();
    this.renderList(this.plugin.items, this.treeEl, 0);
    const empty = this.plugin.items.length === 0;
    this.emptyEl.toggle(empty);
    this.treeEl.toggle(!empty);
    if (!this.current || !this.rows.has(this.current)) this.current = this.visibleItems()[0] ?? null;
    this.updateTabStops();
    this.updateActive();
    this.contentEl.scrollTop = scrollTop;
    if (hadFocus && this.current) this.rows.get(this.current)?.focus({ preventScroll: true });
  }

  private renderList(items: BookmarkItem[], parentEl: HTMLElement, depth: number): void {
    for (const item of items) {
      const group = isGroup(item);
      const folded = group && this.plugin.folded.has(item);
      const itemEl = parentEl.createDiv({ cls: 'tree-item', attr: { 'data-path': dataPath(item) } });
      if (folded) itemEl.addClass('is-collapsed');
      const selfEl = itemEl.createDiv({
        cls: ['tree-item-self', 'bookmark', 'is-clickable', 'tappable'],
        attr: { role: 'treeitem', tabindex: '-1', 'aria-level': String(depth + 1) },
      });
      if (!Platform.isPhone) selfEl.setAttribute('draggable', 'true');
      if (group) {
        selfEl.addClass('mod-collapsible');
        selfEl.setAttribute('aria-expanded', String(!folded));
        const arrowEl = selfEl.createDiv({ cls: ['tree-item-icon', 'collapse-icon'] });
        if (folded) arrowEl.addClass('is-collapsed');
        const arrow = getIcon('right-triangle');
        if (arrow) arrowEl.appendChild(arrow);
      } else {
        setIcon(selfEl.createDiv('tree-item-icon'), iconOf(item));
        if (this.isMissing(item)) selfEl.addClass('is-unresolved');
      }
      selfEl.createDiv('tree-item-inner').createSpan({ cls: 'tree-item-inner-text', text: displayTitle(item) });
      this.rows.set(item, selfEl);
      this.itemOfRow.set(selfEl, item);
      if (group) {
        const childrenEl = itemEl.createDiv({ cls: 'tree-item-children', attr: { role: 'group' } });
        if (!folded) this.renderList(item.items, childrenEl, depth + 1);
      }
    }
  }

  /** A bookmark whose file or folder is gone. */
  private isMissing(item: BookmarkItem): boolean {
    if (item.type !== 'file' && item.type !== 'folder') return false;
    const target = this.app.vault.getAbstractFileByPath(String(item.path ?? ''));
    return item.type === 'file' ? !(target instanceof TFile) : !(target instanceof TFolder);
  }

  private updateActive(): void {
    const path = this.app.workspace.getActiveFile()?.path;
    for (const [item, el] of this.rows) el.toggleClass('is-active', item.type === 'file' && item.path === path && !item.subpath);
    this.updateHeader();
  }

  itemAt(target: EventTarget | null): BookmarkItem | null {
    if (!(target instanceof Element)) return null;
    const row = target.closest('.tree-item-self');
    return row ? (this.itemOfRow.get(row) ?? null) : null;
  }

  /** The items that have a row right now, top to bottom. */
  private visibleItems(): BookmarkItem[] {
    return [...this.rows.keys()];
  }

  private setCurrent(item: BookmarkItem): void {
    if (this.current === item) return;
    this.current = item;
    this.updateTabStops();
  }

  /** One row is the pane's tab stop; the arrows move between rows. */
  private updateTabStops(): void {
    for (const [item, el] of this.rows) el.setAttribute('tabindex', item === this.current ? '0' : '-1');
  }

  private focusItem(item: BookmarkItem | null | undefined): void {
    if (!item) return;
    this.setCurrent(item);
    const el = this.rows.get(item);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: 'nearest' });
  }

  private below(el: HTMLElement | undefined): { x: number; y: number } {
    const rect = (el ?? this.contentEl).getBoundingClientRect();
    return { x: rect.left + 24, y: rect.bottom };
  }

  // -------------------------------------------------------------------------------------------
  // Pointer and keyboard
  // -------------------------------------------------------------------------------------------

  private onClick(evt: MouseEvent): void {
    if (this.longPress?.fired) {
      evt.preventDefault();
      return;
    }
    const item = this.itemAt(evt.target);
    if (!item) return;
    this.setCurrent(item);
    this.plugin.openBookmark(item, Keymap.isModEvent(evt), evt);
  }

  private registerKeys(): void {
    const scope = this.scope as Scope;
    const key = (modifiers: Array<'Mod' | 'Shift' | 'Alt'>, name: string, run: (item: BookmarkItem, evt: KeyboardEvent) => void): void => {
      scope.register(modifiers, name, (evt) => {
        // Only keys pressed on a row of this pane.
        const item = this.contentEl.contains(evt.target as Node) ? this.itemAt(evt.target) : null;
        if (!item) return undefined;
        run(item, evt);
        return false;
      });
    };
    const step = (item: BookmarkItem, delta: number): void => {
      const items = this.visibleItems();
      this.focusItem(items[Math.max(0, Math.min(items.length - 1, items.indexOf(item) + delta))]);
    };
    key([], 'ArrowDown', (item) => step(item, 1));
    key([], 'ArrowUp', (item) => step(item, -1));
    key([], 'Home', () => this.focusItem(this.visibleItems()[0]));
    key([], 'End', () => this.focusItem(this.visibleItems().at(-1)));
    key([], 'ArrowRight', (item) => {
      if (!isGroup(item)) return;
      if (this.plugin.folded.has(item)) this.plugin.setFolded(item, false);
      else step(item, 1);
    });
    key([], 'ArrowLeft', (item) => {
      if (isGroup(item) && !this.plugin.folded.has(item)) this.plugin.setFolded(item, true);
      else this.focusItem(locate(this.plugin.items, item)?.parent);
    });
    key([], 'Enter', (item, evt) => this.plugin.openBookmark(item, Keymap.isModEvent(evt), evt));
    key(['Mod'], 'Enter', (item, evt) => this.plugin.openBookmark(item, Keymap.isModEvent(evt), evt));
    key([], ' ', (item, evt) => this.plugin.openBookmark(item, false, evt));
    key([], 'F2', (item) => void this.editTitle(item));
    key([], 'Delete', (item) => void this.remove(item));
    key(['Mod'], 'Backspace', (item) => void this.remove(item));
    key(['Alt'], 'ArrowUp', (item) => this.shift(item, -1));
    key(['Alt'], 'ArrowDown', (item) => this.shift(item, 1));
  }

  // -------------------------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------------------------

  /** Moves a row one place up or down among its siblings. */
  private shift(item: BookmarkItem, delta: -1 | 1): void {
    const place = locate(this.plugin.items, item);
    if (!place) return;
    const index = delta < 0 ? place.index - 1 : place.index + 2;
    if (index < 0 || index > place.siblings.length) return;
    this.current = item;
    this.plugin.moveItem(item, place.parent, index);
    this.focusItem(item);
  }

  private async editTitle(item: BookmarkItem): Promise<void> {
    const group = isGroup(item);
    const value = await prompt(this.app, {
      title: t(group ? 'group.prompt' : 'title.prompt'),
      value: typeof item.title === 'string' && item.title !== '' ? item.title : displayTitle(item),
      placeholder: group ? undefined : t('title.placeholder'),
    });
    if (value === null) return;
    const title = value.trim();
    if (title === '' && !group) delete item.title;
    else if (title !== '') item.title = title;
    this.current = item;
    this.plugin.changed();
    this.focusItem(item);
  }

  private async remove(item: BookmarkItem): Promise<void> {
    if (isGroup(item) && item.items.length > 0) {
      let count = 0;
      walk(item.items, () => {
        count++;
      });
      const ok = await confirm(this.app, {
        title: t('remove-group.title'),
        message: t('remove-group.message', { name: displayTitle(item), count }),
        cta: t('remove-group.confirm'),
        warning: true,
      });
      if (!ok) return;
    }
    const items = this.visibleItems();
    const index = items.indexOf(item);
    const next = items.slice(index + 1).find((other) => !contains(item, other)) ?? items[index - 1] ?? null;
    this.current = next;
    this.plugin.removeItem(item);
    this.focusItem(next);
  }

  /** Makes a group at the end of `parent` (the top level for `null`) after asking for its name. */
  async newGroup(parent: BookmarkGroup | null): Promise<void> {
    const value = await prompt(this.app, { title: t('group.prompt'), value: t('group.default') });
    if (value === null) return;
    const group: BookmarkGroup = { type: 'group', ctime: Date.now(), title: value.trim() || t('group.default'), items: [] };
    this.current = group;
    this.plugin.addItem(group, parent);
    this.focusItem(group);
  }

  private moveToGroup(item: BookmarkItem): void {
    const choices: Array<BookmarkGroup | null> = [null];
    walk(this.plugin.items, (candidate) => {
      if (isGroup(candidate) && !contains(item, candidate)) choices.push(candidate);
    });
    const here = locate(this.plugin.items, item)?.parent ?? null;
    new GroupPicker(
      this.app,
      choices.filter((choice) => choice !== here),
      (group) => {
        this.current = item;
        if (group && this.plugin.folded.has(group)) this.plugin.folded.delete(group);
        this.plugin.moveItem(item, group, group ? group.items.length : this.plugin.items.length);
      },
    ).open();
  }

  // -------------------------------------------------------------------------------------------
  // Menus
  // -------------------------------------------------------------------------------------------

  private show(menu: Menu, position: MenuPosition): void {
    if (position instanceof MouseEvent) menu.showAtMouseEvent(position);
    else menu.showAtPosition(position);
  }

  private showItemMenu(item: BookmarkItem, position: MenuPosition): void {
    this.setCurrent(item);
    const menu = new Menu();
    menu.addSections(['title', 'open', 'action', 'arrange', 'danger']);
    if (Platform.isPhone) menu.addItem((entry) => entry.setSection('title').setIsLabel(true).setTitle(displayTitle(item)));
    const group = isGroup(item);
    if (item.type === 'file' && !this.isMissing(item)) {
      menu.addItem((entry) =>
        entry
          .setSection('open')
          .setTitle(t('menu.open-tab'))
          .setIcon('lucide-file-plus')
          .onClick(() => this.plugin.openBookmark(item, 'tab')),
      );
      if (Platform.canSplit) {
        menu.addItem((entry) =>
          entry
            .setSection('open')
            .setTitle(t('menu.open-split'))
            .setIcon('lucide-separator-vertical')
            .onClick(() => this.plugin.openBookmark(item, 'split')),
        );
      }
      const explorer = asInternal(this.app).internalPlugins.getEnabledPluginById('file-explorer') as { revealInFolder?(file: O.TAbstractFile): void } | null;
      const file = this.app.vault.getAbstractFileByPath(String(item.path));
      if (explorer?.revealInFolder && file) {
        menu.addItem((entry) =>
          entry
            .setSection('open')
            .setTitle(t('menu.reveal'))
            .setIcon('lucide-locate-fixed')
            .onClick(() => explorer.revealInFolder?.(file)),
        );
      }
    }
    if (group) {
      menu.addItem((entry) =>
        entry
          .setSection('action')
          .setTitle(t('menu.new-group'))
          .setIcon('lucide-folder-plus')
          .onClick(() => void this.newGroup(item)),
      );
    }
    menu.addItem((entry) =>
      entry
        .setSection('action')
        .setTitle(t('menu.rename'))
        .setIcon('lucide-pencil')
        .onClick(() => void this.editTitle(item)),
    );
    const place = locate(this.plugin.items, item);
    if (place) {
      menu.addItem((entry) =>
        entry
          .setSection('arrange')
          .setTitle(t('menu.move-up'))
          .setIcon('lucide-arrow-up')
          .setDisabled(place.index === 0)
          .onClick(() => this.shift(item, -1)),
      );
      menu.addItem((entry) =>
        entry
          .setSection('arrange')
          .setTitle(t('menu.move-down'))
          .setIcon('lucide-arrow-down')
          .setDisabled(place.index === place.siblings.length - 1)
          .onClick(() => this.shift(item, 1)),
      );
      menu.addItem((entry) =>
        entry
          .setSection('arrange')
          .setTitle(t('menu.move-to-group'))
          .setIcon('lucide-folder-input')
          .onClick(() => this.moveToGroup(item)),
      );
    }
    menu.addItem((entry) =>
      entry
        .setSection('danger')
        .setTitle(t(group ? 'menu.remove-group' : 'menu.remove'))
        .setIcon('lucide-trash-2')
        .setWarning(true)
        .onClick(() => void this.remove(item)),
    );
    this.show(menu, position);
  }

  private showPaneMenu(position: MenuPosition): void {
    const menu = new Menu();
    menu.addItem((entry) =>
      entry
        .setTitle(t('menu.new-group'))
        .setIcon('lucide-folder-plus')
        .onClick(() => void this.newGroup(null)),
    );
    this.show(menu, position);
  }

  // -------------------------------------------------------------------------------------------
  // Drag and drop
  // -------------------------------------------------------------------------------------------

  private get dragManager(): DragManagerLike {
    return asInternal(this.app).dragManager as unknown as DragManagerLike;
  }

  private onDragStart(evt: DragEvent): void {
    const item = this.itemAt(evt.target);
    if (!item) {
      evt.preventDefault();
      return;
    }
    this.dragging = item;
    this.setCurrent(item);
    // A redraw during the drag takes the row out of the pane, and its `dragend` no longer reaches
    // the pane or the document: it is handled at the row (as the file tree does).
    const row = this.rows.get(item);
    const relay = (): void => {
      row?.removeEventListener('dragend', relay);
      if (this.dragging === item) this.dragging = null;
      this.clearDrop();
      if (row && !row.isConnected) row.ownerDocument.dispatchEvent(new Event('dragend'));
    };
    row?.addEventListener('dragend', relay);
    if (item.type === 'file' && typeof item.path === 'string') {
      // A note bookmark dragged into a note becomes a link there.
      const manager = this.dragManager;
      const linktext = item.path.replace(/\.md$/i, '') + (typeof item.subpath === 'string' ? item.subpath : '');
      manager.onDragStart(evt, manager.dragLink(evt, linktext, '', displayTitle(item)));
    } else if (evt.dataTransfer) {
      evt.dataTransfer.effectAllowed = 'move';
      evt.dataTransfer.setData('text/plain', displayTitle(item));
    }
  }

  /** The files a drag from the file tree carries, to be bookmarked where they are dropped. */
  private draggedFiles(): O.TAbstractFile[] {
    if (this.dragging) return [];
    const draggable = this.dragManager.draggable;
    if (!draggable || (draggable.type !== 'file' && draggable.type !== 'folder' && draggable.type !== 'files')) return [];
    return draggable.files ?? (draggable.file ? [draggable.file] : []);
  }

  /** Where a drop at the pointer would put a row, or `null` when it cannot go there. */
  private placeAt(evt: DragEvent): DropPlace | null {
    const items = this.plugin.items;
    const moving = this.dragging;
    const target = this.itemAt(evt.target);
    let place: DropPlace;
    if (!target) {
      // Below the last row: the end of the top level.
      const last = this.treeEl.lastElementChild?.querySelector<HTMLElement>(':scope > .tree-item-self') ?? null;
      place = { parent: null, index: items.length, into: null, line: last ? { el: last, after: true } : null };
    } else {
      const el = this.rows.get(target) as HTMLElement;
      const rect = el.getBoundingClientRect();
      const offset = (evt.clientY - rect.top) / Math.max(1, rect.height);
      const at = locate(items, target);
      if (!at) return null;
      const folded = isGroup(target) && this.plugin.folded.has(target);
      if (isGroup(target) && offset > 0.3 && (!folded || offset < 0.7)) {
        // Onto a group: into it. An open group shows its members right below, so the row becomes
        // the first of them; a folded one takes it at its end.
        place = { parent: target, index: folded ? target.items.length : 0, into: target, line: null };
      } else {
        const after = offset >= 0.5;
        place = { parent: at.parent, index: at.index + (after ? 1 : 0), into: null, line: { el, after } };
      }
    }
    if (moving) {
      if (place.parent && contains(moving, place.parent)) return null;
      const from = locate(items, moving);
      // Dropping a row where it already is changes nothing: no line is shown for it.
      if (from && (from.parent ?? null) === place.parent && !place.into && (place.index === from.index || place.index === from.index + 1)) return null;
    }
    return place;
  }

  private onDragOver(evt: DragEvent): void {
    if (!this.dragging && this.draggedFiles().length === 0) return;
    const place = this.placeAt(evt);
    if (!place) {
      this.clearDrop();
      if (evt.dataTransfer) evt.dataTransfer.dropEffect = 'none';
      return;
    }
    evt.preventDefault();
    if (evt.dataTransfer) evt.dataTransfer.dropEffect = this.dragging ? 'move' : 'link';
    this.showDrop(place);
  }

  private showDrop(place: DropPlace): void {
    this.place = place;
    const intoEl = place.into ? (this.rows.get(place.into) ?? null) : null;
    if (this.dropTargetEl !== intoEl) {
      this.dropTargetEl?.removeClass('is-being-dragged-over');
      this.dropTargetEl = intoEl;
      intoEl?.addClass('is-being-dragged-over');
    }
    if (!place.line) {
      this.indicatorEl.detach();
      return;
    }
    const content = this.contentEl.getBoundingClientRect();
    const row = place.line.el.getBoundingClientRect();
    const inner = place.line.el.querySelector('.tree-item-icon')?.getBoundingClientRect() ?? row;
    const y = (place.line.after ? row.bottom : row.top) - content.top + this.contentEl.scrollTop;
    const start = getComputedStyle(this.contentEl).direction === 'rtl' ? content.right - inner.right : inner.left - content.left;
    this.indicatorEl.style.top = `${Math.round(y)}px`;
    this.indicatorEl.style.insetInlineStart = `${Math.max(0, Math.round(start))}px`;
    if (this.indicatorEl.parentElement !== this.contentEl) this.contentEl.appendChild(this.indicatorEl);
  }

  private clearDrop(): void {
    this.place = null;
    this.dropTargetEl?.removeClass('is-being-dragged-over');
    this.dropTargetEl = null;
    this.indicatorEl.detach();
  }

  private onDrop(evt: DragEvent): void {
    // The place the line showed is the place the row goes.
    const place = this.place;
    const moving = this.dragging;
    const files = this.draggedFiles();
    this.dragging = null;
    this.clearDrop();
    if (!place) return;
    evt.preventDefault();
    if (place.into && this.plugin.folded.has(place.into)) this.plugin.folded.delete(place.into);
    if (moving) {
      this.current = moving;
      this.plugin.moveItem(moving, place.parent, place.index);
      return;
    }
    const target = place.parent ? place.parent.items : this.plugin.items;
    let index = place.index;
    for (const file of files) {
      if (this.plugin.bookmarkOf(file)) continue;
      target.splice(index++, 0, { type: file instanceof TFolder ? 'folder' : 'file', ctime: Date.now() + index, path: file.path });
    }
    this.plugin.changed();
  }
}

/** "Move to group…": the groups a bookmark can go to, and the top level. */
class GroupPicker extends FuzzySuggestModal<BookmarkGroup | null> {
  private groups: Array<BookmarkGroup | null>;
  private choose: (group: BookmarkGroup | null) => void;

  constructor(app: O.App, groups: Array<BookmarkGroup | null>, choose: (group: BookmarkGroup | null) => void) {
    super(app);
    this.groups = groups;
    this.choose = choose;
    this.setPlaceholder(t('group.pick'));
  }

  getItems(): Array<BookmarkGroup | null> {
    return this.groups;
  }

  getItemText(group: BookmarkGroup | null): string {
    return group ? displayTitle(group) : t('menu.no-group');
  }

  onChooseItem(group: BookmarkGroup | null): void {
    this.choose(group);
  }
}
