// Core plugin `bookmarks`: the bookmark list (`bookmarks.json`), its pane, and the ways to bookmark
// things from where they are (file menus, the editor menu, the search results menu, commands).
// Dataview reads `instance.items`, so that array exists from construction and is changed in place.
import { MarkdownView, Notice, Plugin, TFile, TFolder, debounce } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import type { InternalPluginDefinition } from '@obsidian/internal';
import type * as O from 'obsidian';
import {
  displayTitle,
  findByPath,
  findItem,
  isGroup,
  locate,
  moveItem,
  readItems,
  removeItem,
  rewritePaths,
  walk,
  type BookmarkGroup,
  type BookmarkItem,
} from './store';
import { t } from './strings';
import { BOOKMARKS_VIEW_TYPE, BookmarksView } from './view';

/** Per-vault, per-device list of folded groups, by creation time (`app.saveLocalStorage`). */
const FOLDED_KEY = 'bookmarks-folded';
/** Set once the pane was put into the layout of this device. */
const PLACED_KEY = 'bookmarks-pane-placed';

interface CoreInstance {
  openGlobalSearch?(query: string): void;
  getGlobalSearchQuery?(): string;
  revealInFolder?(file: O.TAbstractFile): void;
}

export class BookmarksPlugin extends Plugin {
  /** The bookmark tree; the same array as `options.items`. */
  items: BookmarkItem[] = [];
  /** Assigned by the plugin manager: the parsed `bookmarks.json`. */
  options: Record<string, unknown> = {};
  /** Groups shown folded on this device. */
  folded = new Set<BookmarkItem>();
  /** Counts saves of the list made here; a rename written meanwhile does not replace a newer one. */
  private revision = 0;

  async onload(): Promise<void> {
    this.loadItems();
    this.registerView(BOOKMARKS_VIEW_TYPE, (leaf) => new BookmarksView(leaf, this) as unknown as O.View);
    this.registerCommands();
    this.registerMenus();
    // A folder rename or a sync brings many events at once: one save and one redraw for all of them.
    let dirty = false;
    let renames: Array<[string, string]> = [];
    const settle = debounce(
      () => {
        if (dirty) this.followRenames(renames);
        else this.refreshViews();
        dirty = false;
        renames = [];
      },
      60,
      true,
    );
    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => {
        renames.push([oldPath, file.path]);
        if (rewritePaths(this.items, oldPath, file.path)) dirty = true;
        settle();
      }),
    );
    // A bookmark shows whether what it points at exists.
    this.registerEvent(this.app.vault.on('delete', () => settle()));
    this.registerEvent(this.app.vault.on('create', () => settle()));
    this.register(() => settle.cancel());
    this.app.workspace.onLayoutReady(() => void this.placeOnce().catch((error: unknown) => console.error(error)));
  }

  /** Another device changed `bookmarks.json`: the list on screen follows. */
  onExternalSettingsChange(): void {
    this.loadItems();
    this.refreshViews();
  }

  private loadItems(): void {
    const next = readItems(this.options);
    // In place: plugins hold on to the array.
    this.items.splice(0, this.items.length, ...next);
    this.options.items = this.items;
    const stored: unknown = asInternal(this.app).loadLocalStorage(FOLDED_KEY);
    const ctimes = new Set(Array.isArray(stored) ? stored : []);
    this.folded.clear();
    walk(this.items, (item) => {
      if (isGroup(item) && ctimes.has(item.ctime)) this.folded.add(item);
    });
  }

  /** Writes the list and redraws the panes. */
  changed(): void {
    this.revision++;
    this.options.items = this.items;
    void this.saveData(this.options).catch((error: unknown) => console.error(error));
    this.refreshViews();
  }

  /**
   * Writes renames into `bookmarks.json` as the file is now, not as the list held here: a reconnect
   * replays renames before it brings what another device saved meanwhile, and saving this list then
   * would put it over theirs. What was written becomes the list on screen.
   */
  private followRenames(renames: Array<[string, string]>): void {
    this.refreshViews();
    const revision = this.revision;
    const mtime = Date.now();
    // Runs again on the newer text when another write gets in first, so it keeps nothing between runs.
    const rewrite = (text: string): string => {
      const data: unknown = JSON.parse(text);
      const record = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
      const items = readItems(record);
      for (const [from, to] of renames) rewritePaths(items, from, to);
      return JSON.stringify({ ...record, items }, undefined, 2);
    };
    const path = asInternal(this.app).vault.getConfigFile(this.manifest.id);
    this.app.vault.adapter.process(path, rewrite, { mtime }).then(
      (text) => {
        // Stamped like `saveData` does, so the echo of this write is not taken for another device's.
        this._lastDataModifiedTime = Math.max(this._lastDataModifiedTime, mtime);
        // The list was saved here meanwhile: that save is the newer one.
        if (revision !== this.revision) return;
        const data = JSON.parse(text) as Record<string, unknown>;
        const same = JSON.stringify(readItems(data)) === JSON.stringify(this.items);
        this.options = data;
        if (same) {
          // The objects on screen stay, and with them the keyboard row and the folded groups.
          this.options.items = this.items;
          return;
        }
        this.loadItems();
        this.refreshViews();
      },
      (error: unknown) => {
        // No file yet: there is nothing to put this list over.
        if ((error as { code?: unknown } | null)?.code === 'ENOENT') this.changed();
        else console.error(error);
      },
    );
  }

  private views(): BookmarksView[] {
    const views: BookmarksView[] = [];
    for (const leaf of this.app.workspace.getLeavesOfType(BOOKMARKS_VIEW_TYPE)) {
      const view: unknown = leaf.view;
      if (view instanceof BookmarksView) views.push(view);
    }
    return views;
  }

  refreshViews(): void {
    for (const view of this.views()) view.refresh();
  }

  setFolded(group: BookmarkItem, folded: boolean): void {
    if (folded) this.folded.add(group);
    else this.folded.delete(group);
    const ctimes: number[] = [];
    walk(this.items, (item) => {
      if (this.folded.has(item)) ctimes.push(item.ctime);
    });
    asInternal(this.app).saveLocalStorage(FOLDED_KEY, ctimes.length > 0 ? ctimes : null);
    this.refreshViews();
  }

  private async ensureLeaf(): Promise<O.WorkspaceLeaf | null> {
    const workspace = this.app.workspace;
    const existing = workspace.getLeavesOfType(BOOKMARKS_VIEW_TYPE)[0];
    if (existing) return existing;
    const leaf = workspace.getLeftLeaf(false);
    if (!leaf) return null;
    await leaf.setViewState({ type: BOOKMARKS_VIEW_TYPE, state: {} });
    return leaf;
  }

  /**
   * A layout saved before this pane existed gets it once, at the end of the left drawer. Once only
   * (per device): a pane the user closed afterwards stays closed until "Show bookmarks" is used.
   */
  private async placeOnce(): Promise<void> {
    const app = asInternal(this.app);
    if (app.loadLocalStorage(PLACED_KEY)) return;
    app.saveLocalStorage(PLACED_KEY, true);
    const drawer = this.app.workspace.leftSplit as unknown as { children?: O.WorkspaceLeaf[]; currentTab?: number; selectTab?: (leaf: O.WorkspaceLeaf) => void } | null;
    const shown = drawer?.children?.[drawer.currentTab ?? 0];
    const leaf = await this.ensureLeaf();
    // Placed, not shown: the tab that was in front of the drawer stays in front.
    if (leaf && shown && shown !== leaf && drawer?.children?.includes(shown)) drawer.selectTab?.(shown);
  }

  async showBookmarks(): Promise<void> {
    const leaf = await this.ensureLeaf();
    if (leaf) await this.app.workspace.revealLeaf(leaf);
  }

  // -------------------------------------------------------------------------------------------
  // The members other plugins call (CorePluginInstanceMembers)
  // -------------------------------------------------------------------------------------------

  getBookmarks(): BookmarkItem[] {
    return this.items;
  }

  /** Adds a bookmark at the end of `parent` (a group) or of the top level. */
  addItem(item: BookmarkItem, parent?: BookmarkItem | null): void {
    if (typeof item.ctime !== 'number') item.ctime = Date.now();
    const target = isGroup(parent) && locate(this.items, parent) ? parent.items : this.items;
    target.push(item);
    this.changed();
  }

  removeItem(item: BookmarkItem): void {
    if (!removeItem(this.items, item)) return;
    this.folded.delete(item);
    this.changed();
  }

  /** Moves an item; see `moveItem` in store.ts. */
  moveItem(item: BookmarkItem, parent: BookmarkGroup | null, index: number): void {
    if (moveItem(this.items, item, parent, index)) this.changed();
  }

  /** Opens what a bookmark points at. `pane` is what `Keymap.isModEvent` returns. */
  openBookmark(item: BookmarkItem, pane?: O.PaneType | boolean, _evt?: unknown): void {
    const app = asInternal(this.app);
    const core = (id: string): CoreInstance | null => app.internalPlugins.getEnabledPluginById(id) as CoreInstance | null;
    switch (item.type) {
      case 'file': {
        const file = this.app.vault.getAbstractFileByPath(String(item.path ?? ''));
        if (!(file instanceof TFile)) {
          new Notice(t('notice.missing', { name: displayTitle(item) }));
          return;
        }
        // By file, not as link text: a `#` in the path is part of the name, not a heading.
        const subpath = typeof item.subpath === 'string' ? item.subpath : '';
        void this.app.workspace.getLeaf(pane ?? false).openFile(file, { eState: subpath ? { subpath } : {} });
        return;
      }
      case 'folder': {
        const folder = this.app.vault.getAbstractFileByPath(String(item.path ?? ''));
        if (!(folder instanceof TFolder)) {
          new Notice(t('notice.missing', { name: displayTitle(item) }));
          return;
        }
        const explorer = core('file-explorer');
        if (explorer?.revealInFolder) explorer.revealInFolder(folder);
        else new Notice(t('notice.no-explorer'));
        return;
      }
      case 'search': {
        const search = core('global-search');
        if (search?.openGlobalSearch) search.openGlobalSearch(String(item.query ?? ''));
        else new Notice(t('notice.no-search-plugin'));
        return;
      }
      case 'url':
        if (typeof item.url === 'string') window.open(item.url, '_blank', 'noopener');
        return;
      case 'graph':
        if (!app.viewRegistry.getViewCreatorByType('graph')) {
          new Notice(t('notice.no-graph'));
          return;
        }
        void this.app.workspace.getLeaf(pane ?? false).setViewState({ type: 'graph', state: (item.options ?? {}) as Record<string, unknown>, active: true });
        return;
      case 'group':
        this.setFolded(item, !this.folded.has(item));
        return;
      default:
    }
  }

  // -------------------------------------------------------------------------------------------
  // Bookmarking
  // -------------------------------------------------------------------------------------------

  /** The bookmark of a file or folder itself (not of a heading in it). */
  bookmarkOf(file: O.TAbstractFile): BookmarkItem | null {
    return findByPath(this.items, file instanceof TFolder ? 'folder' : 'file', file.path);
  }

  /** Bookmarks a file or folder, or removes its bookmark; says what it did. */
  toggleFile(file: O.TAbstractFile): void {
    const existing = this.bookmarkOf(file);
    if (existing) {
      this.removeItem(existing);
      new Notice(t('notice.removed'));
      return;
    }
    const item: BookmarkItem = { type: file instanceof TFolder ? 'folder' : 'file', ctime: Date.now(), path: file.path };
    this.addItem(item);
    new Notice(t('notice.added', { name: displayTitle(item) }));
  }

  /** Bookmarks a heading (`#Heading`) or a block (`#^id`) of a note. */
  bookmarkSubpath(file: O.TFile, subpath: string): void {
    const existing = findByPath(this.items, 'file', file.path, subpath);
    if (existing) {
      new Notice(t('notice.exists', { name: displayTitle(existing) }));
      return;
    }
    const item: BookmarkItem = { type: 'file', ctime: Date.now(), path: file.path, subpath };
    this.addItem(item);
    new Notice(t('notice.added', { name: displayTitle(item) }));
  }

  bookmarkSearch(query: string): void {
    const text = query.trim();
    if (!text) {
      new Notice(t('notice.no-search'));
      return;
    }
    const existing = findItem(this.items, (item) => item.type === 'search' && item.query === text);
    if (existing) {
      new Notice(t('notice.exists', { name: text }));
      return;
    }
    this.addItem({ type: 'search', ctime: Date.now(), query: text });
    new Notice(t('notice.added', { name: text }));
  }

  /** The query of the search pane, wherever the search plugin keeps it. */
  private currentSearchQuery(): string {
    const app = asInternal(this.app);
    const search = app.internalPlugins.getEnabledPluginById('global-search') as CoreInstance | null;
    try {
      const query = search?.getGlobalSearchQuery?.();
      if (typeof query === 'string' && query !== '') return query;
    } catch (error) {
      console.error(error);
    }
    for (const leaf of this.app.workspace.getLeavesOfType('search')) {
      const query = (leaf.getViewState().state as { query?: unknown } | undefined)?.query;
      if (typeof query === 'string' && query !== '') return query;
    }
    return '';
  }

  /** The heading the cursor is in: its link subpath (`#Heading`), or `null`. */
  headingAtCursor(editor: O.Editor, file: O.TFile): string | null {
    const line = editor.getCursor().line;
    const heading = this.app.metadataCache.getFileCache(file)?.headings?.find((candidate) => candidate.position.start.line === line);
    return heading ? `#${heading.heading}` : null;
  }

  /** The block the cursor is in, if it carries an id: its link subpath (`#^id`), or `null`. */
  blockAtCursor(editor: O.Editor, file: O.TFile): string | null {
    const line = editor.getCursor().line;
    const blocks = this.app.metadataCache.getFileCache(file)?.blocks ?? {};
    for (const block of Object.values(blocks)) {
      if (block.position.start.line <= line && block.position.end.line >= line) return `#^${block.id}`;
    }
    return null;
  }

  private activeEditor(): { editor: O.Editor; file: O.TFile } | null {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView as unknown as O.Constructor<O.MarkdownView>);
    const editor = view?.editor ?? this.app.workspace.activeEditor?.editor;
    const file = view?.file ?? this.app.workspace.activeEditor?.file;
    return editor && file ? { editor, file } : null;
  }

  private registerCommands(): void {
    this.addCommand({ id: 'open', name: t('command.open'), icon: 'lucide-bookmark', callback: () => void this.showBookmarks() });
    this.addCommand({
      id: 'bookmark-current-view',
      name: t('command.bookmark-current-view'),
      icon: 'lucide-bookmark-plus',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || this.bookmarkOf(file)) return false;
        if (!checking) this.toggleFile(file);
        return true;
      },
    });
    this.addCommand({
      id: 'unbookmark-current-view',
      name: t('command.unbookmark-current-view'),
      icon: 'lucide-bookmark-minus',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !this.bookmarkOf(file)) return false;
        if (!checking) this.toggleFile(file);
        return true;
      },
    });
    this.addCommand({
      id: 'bookmark-current-search',
      name: t('command.bookmark-current-search'),
      icon: 'lucide-search',
      callback: () => this.bookmarkSearch(this.currentSearchQuery()),
    });
    this.addCommand({
      id: 'bookmark-current-heading',
      name: t('command.bookmark-current-heading'),
      icon: 'lucide-heading',
      checkCallback: (checking) => {
        const active = this.activeEditor();
        if (!active) return false;
        if (checking) return true;
        const subpath = this.headingAtCursor(active.editor, active.file);
        if (subpath) this.bookmarkSubpath(active.file, subpath);
        else new Notice(t('notice.no-heading'));
        return true;
      },
    });
    this.addCommand({
      id: 'bookmark-current-section',
      name: t('command.bookmark-current-section'),
      icon: 'lucide-toy-brick',
      checkCallback: (checking) => {
        const active = this.activeEditor();
        if (!active) return false;
        if (checking) return true;
        const subpath = this.headingAtCursor(active.editor, active.file) ?? this.blockAtCursor(active.editor, active.file);
        if (subpath) this.bookmarkSubpath(active.file, subpath);
        else new Notice(t('notice.no-block'));
        return true;
      },
    });
    this.addCommand({
      id: 'bookmark-all-tabs',
      name: t('command.bookmark-all-tabs'),
      icon: 'lucide-bookmark-plus',
      callback: () => {
        const paths: string[] = [];
        this.app.workspace.iterateRootLeaves((leaf) => {
          const path = (leaf.getViewState().state as { file?: unknown } | undefined)?.file;
          if (typeof path === 'string' && !paths.includes(path)) paths.push(path);
        });
        if (paths.length === 0) {
          new Notice(t('notice.no-file'));
          return;
        }
        const now = Date.now();
        const group: BookmarkGroup = { type: 'group', ctime: now, title: t('group.all-tabs'), items: paths.map((path, index) => ({ type: 'file', ctime: now + index, path })) };
        this.addItem(group);
        new Notice(t('notice.tabs', { count: paths.length, name: t('group.all-tabs') }));
      },
    });
  }

  private registerMenus(): void {
    const workspace = asInternal(this.app).workspace;
    this.registerEvent(
      workspace.on('file-menu', (menu, file) => {
        const bookmarked = !!this.bookmarkOf(file);
        menu.addItem((item) =>
          item
            .setSection('action')
            .setTitle(t(bookmarked ? 'menu.unbookmark' : 'menu.bookmark'))
            .setIcon(bookmarked ? 'lucide-bookmark-minus' : 'lucide-bookmark-plus')
            .onClick(() => this.toggleFile(file)),
        );
      }),
    );
    this.registerEvent(
      workspace.on('editor-menu', (menu, editor, info) => {
        const file = info?.file;
        if (!file) return;
        const heading = this.headingAtCursor(editor, file);
        const block = heading ? null : this.blockAtCursor(editor, file);
        const subpath = heading ?? block;
        if (!subpath) return;
        menu.addItem((item) =>
          item
            .setSection('action')
            .setTitle(t(heading ? 'menu.bookmark-heading' : 'menu.bookmark-block'))
            .setIcon('lucide-bookmark-plus')
            .onClick(() => this.bookmarkSubpath(file, subpath)),
        );
      }),
    );
    // Fired by the search pane for the menu of its results; the first argument is the menu.
    this.registerEvent(
      workspace.on('search:results-menu', (menu: unknown) => {
        const target = menu as O.Menu | undefined;
        if (!target || typeof target.addItem !== 'function') return;
        target.addItem((item) =>
          item
            .setSection('action')
            .setTitle(t('menu.bookmark-search'))
            .setIcon('lucide-bookmark-plus')
            .onClick(() => this.bookmarkSearch(this.currentSearchQuery())),
        );
      }),
    );
  }
}

const definition: InternalPluginDefinition = {
  id: 'bookmarks',
  name: t('plugin.name'),
  description: t('plugin.description'),
  defaultOn: true,
  create: (app, manifest) => new BookmarksPlugin(app, manifest),
};

export default definition;
