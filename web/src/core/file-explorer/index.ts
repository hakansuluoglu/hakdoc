// Core plugin `file-explorer`: the file tree pane and the commands that create, move and copy
// files. Other plugins reach it as `app.internalPlugins.getPluginById('file-explorer').instance`
// (Copilot calls `revealInFolder`) and read the view's `fileItems`.
import { MarkdownView, Notice, Plugin, TFile } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import type { InternalPluginDefinition } from '@obsidian/internal';
import type * as O from 'obsidian';
import type { App, PaneType, PluginManifest, WorkspaceLeaf } from 'obsidian';
import { FileActions } from './actions';
import { MENU_SOURCE } from './menu';
import { MoveModal } from './move-modal';
import { t } from './strings';
import { FILE_EXPLORER_VIEW_TYPE, FileExplorerView } from './view';

/** Per-vault, per-device mark: the pane has been placed (and shown) once on this device. */
const PLACED_KEY = 'file-explorer-placed';

export class FileExplorerPlugin extends Plugin {
  actions: FileActions;

  constructor(app: App, manifest: PluginManifest) {
    super(app, manifest);
    this.actions = new FileActions(app);
  }

  async onload(): Promise<void> {
    this.registerView(FILE_EXPLORER_VIEW_TYPE, (leaf) => new FileExplorerView(leaf, this) as unknown as O.View);
    this.registerHoverLinkSource(FILE_EXPLORER_VIEW_TYPE, { display: t('plugin.name'), defaultMod: true });

    this.addCommand({ id: 'new-file', name: t('command.new-file'), icon: 'lucide-file-plus', callback: () => void this.newNote(null) });
    this.addCommand({
      id: 'new-file-in-current-tab',
      name: t('command.new-file-in-current-tab'),
      icon: 'lucide-file-plus',
      callback: () => void this.newNote(false),
    });
    this.addCommand({
      id: 'new-file-in-new-pane',
      name: t('command.new-file-in-new-pane'),
      icon: 'lucide-separator-vertical',
      callback: () => void this.newNote('split'),
    });
    this.addCommand({ id: 'new-folder', name: t('command.new-folder'), icon: 'lucide-folder-plus', callback: () => void this.newFolder() });
    this.addCommand({ id: 'open', name: t('command.open'), icon: 'lucide-folder-closed', callback: () => void this.showExplorer() });
    this.addCommand({
      id: 'reveal-active-file',
      name: t('command.reveal-active-file'),
      icon: 'lucide-locate-fixed',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) return false;
        if (!checking) this.revealInFolder(file);
        return true;
      },
    });
    this.addCommand({
      id: 'move-file',
      name: t('command.move-file'),
      icon: 'lucide-folder-input',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) return false;
        if (!checking) new MoveModal(this.app, [file], (folder) => void this.actions.move([file], folder)).open();
        return true;
      },
    });
    this.addCommand({
      id: 'duplicate-file',
      name: t('command.duplicate-file'),
      icon: 'lucide-copy',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) return false;
        if (!checking) void this.duplicateActive(file);
        return true;
      },
    });

    // Menus of a file opened elsewhere (a tab's menu, a link) lead back to its place in the tree.
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file, source) => {
        if (source === MENU_SOURCE) return;
        menu.addItem((item) =>
          item
            .setSection('view')
            .setTitle(t('menu.reveal'))
            .setIcon('lucide-locate-fixed')
            .onClick(() => this.revealInFolder(file)),
        );
      }),
    );

    this.app.workspace.onLayoutReady(() => void this.placeAtStart().catch((error: unknown) => console.error(error)));
  }

  /** The pane, if it is open and its view exists. */
  getView(): FileExplorerView | null {
    for (const leaf of this.app.workspace.getLeavesOfType(FILE_EXPLORER_VIEW_TYPE)) {
      const view: unknown = leaf.view;
      if (view instanceof FileExplorerView) return view;
    }
    return null;
  }

  /**
   * At start-up the pane is put back when the layout has none. The first time that happens on a
   * device it is also brought to the front of its drawer (without opening the drawer): a new
   * device, or a layout that predates the pane, opens on the files and not on whichever pane was
   * placed before it. Afterwards the tab on show stays on show.
   */
  private async placeAtStart(): Promise<void> {
    const had = this.app.workspace.getLeavesOfType(FILE_EXPLORER_VIEW_TYPE).length > 0;
    const leaf = await this.ensureLeaf();
    const app = asInternal(this.app);
    if (!leaf || app.loadLocalStorage(PLACED_KEY)) return;
    app.saveLocalStorage(PLACED_KEY, true);
    if (had) return;
    const parent = (leaf as unknown as { parent?: { selectTab?: (leaf: WorkspaceLeaf) => void } }).parent;
    parent?.selectTab?.(leaf);
  }

  /**
   * A layout saved without the pane (by an earlier version, or while the plugin was off) gets it
   * back as the first tab of the left drawer; the tab on show there stays on show.
   */
  private async ensureLeaf(): Promise<WorkspaceLeaf | null> {
    const workspace = this.app.workspace;
    const existing = workspace.getLeavesOfType(FILE_EXPLORER_VIEW_TYPE)[0];
    if (existing) return existing;
    const drawer = workspace.leftSplit as O.WorkspaceItem | null;
    if (!drawer) return null;
    // The public API only appends to a sidebar; the host's own method can put the tab first.
    const host = workspace as unknown as { createLeafInTabGroup?: (tabs: O.WorkspaceItem, index?: number) => WorkspaceLeaf };
    const leaf = typeof host.createLeafInTabGroup === 'function' ? host.createLeafInTabGroup(drawer, 0) : workspace.getLeftLeaf(false);
    if (!leaf) return null;
    await leaf.setViewState({ type: FILE_EXPLORER_VIEW_TYPE, state: {} });
    return leaf;
  }

  /** Brings the pane to the front (opening its drawer), puts the keyboard into it and returns its view. */
  async showExplorer(): Promise<FileExplorerView | null> {
    const leaf = await this.ensureLeaf();
    if (!leaf) return null;
    await this.app.workspace.revealLeaf(leaf);
    return (leaf.view as unknown) instanceof FileExplorerView ? (leaf.view as unknown as FileExplorerView) : null;
  }

  /** Shows `file` in the tree: opens the pane, unfolds the folders above it, scrolls to it. */
  revealInFolder(file: O.TAbstractFile): void {
    void this.showExplorer().then((view) => view?.reveal(file, { focus: true }));
  }

  /**
   * Creates a note where new notes go and opens it with the caret in its title, ready to be named.
   * `pane` says where: `null` reuses an empty tab and otherwise opens a new one, `false` the current tab.
   */
  async newNote(pane: PaneType | false | null): Promise<O.TFile | null> {
    const workspace = asInternal(this.app).workspace;
    const active = workspace.getActiveFile();
    const file = await this.actions.createNote(this.app.fileManager.getNewFileParent(active?.path ?? ''));
    if (!file) return null;
    let leaf: WorkspaceLeaf;
    if (pane === null) {
      const current = workspace.getLeaf(false);
      leaf = current.view.getViewType() === 'empty' ? current : workspace.getLeaf('tab');
    } else {
      leaf = workspace.getLeaf(pane);
    }
    await leaf.openFile(file, { active: true, state: { mode: 'source' }, eState: { rename: 'all' } });
    // The note view puts the caret into its inline title (`rename`); where that title is switched
    // off, the tab title takes its place.
    const view = leaf.view;
    const focused = document.activeElement;
    if (view instanceof MarkdownView && !(focused instanceof HTMLElement && focused.matches('.inline-title'))) this.editTitle(view);
    return file;
  }

  /** Selects the tab title of a fresh note so that typing names it; Enter then moves on to the text. */
  private editTitle(view: MarkdownView): void {
    const titleEl = (view as unknown as { titleEl?: HTMLElement }).titleEl;
    if (!titleEl || !titleEl.isConnected || titleEl.getClientRects().length === 0 || titleEl.getAttribute('contenteditable') === 'false') return;
    titleEl.focus();
    if (titleEl.ownerDocument.activeElement === titleEl) titleEl.ownerDocument.getSelection()?.selectAllChildren(titleEl);
  }

  /** A new folder where new notes go, shown in the tree with its name being edited. */
  async newFolder(): Promise<void> {
    const view = await this.showExplorer();
    if (view) {
      await view.createFolder(null);
      return;
    }
    const active = this.app.workspace.getActiveFile();
    await this.actions.createFolder(this.app.fileManager.getNewFileParent(active?.path ?? ''));
  }

  private async duplicateActive(file: O.TFile): Promise<void> {
    const copy = await this.actions.duplicate(file);
    if (!(copy instanceof TFile)) return;
    if (!asInternal(this.app).viewRegistry.getTypeByExtension(copy.extension)) {
      new Notice(t('notice.no-view', { ext: copy.extension }));
      return;
    }
    await this.app.workspace.getLeaf('tab').openFile(copy, { active: true });
  }
}

const definition: InternalPluginDefinition = {
  id: 'file-explorer',
  name: t('plugin.name'),
  description: t('plugin.description'),
  defaultOn: true,
  create: (app, manifest) => new FileExplorerPlugin(app, manifest),
};

export default definition;
