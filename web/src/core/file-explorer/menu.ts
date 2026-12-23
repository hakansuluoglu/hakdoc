// The menus of the file tree. Each one is built here and then offered to plugins through the
// `file-menu` / `files-menu` workspace events (Templater, Kanban and Copilot add their items there)
// before it is shown.
import { Menu, Platform, TFile, TFolder } from '@obsidian';
import type * as O from 'obsidian';
import { SORT_ORDERS, type SortOrder } from './sort';
import { t, type StringKey } from './strings';
import type { FileExplorerView } from './view';

/** The `source` argument plugins get with menus opened from the file tree. */
export const MENU_SOURCE = 'file-explorer-context-menu';

/** Display order of the sections; plugins file their items into these by name. */
const SECTIONS = ['title', 'open', 'action-primary', 'action', 'info', 'view', 'system', '', 'danger'];

export type MenuPosition = MouseEvent | { x: number; y: number };

function createMenu(title: string): Menu {
  const menu = new Menu();
  menu.addSections(SECTIONS);
  // A sheet has no anchor that says what it is about; the name does.
  if (Platform.isPhone) menu.addItem((item) => item.setSection('title').setIsLabel(true).setTitle(title));
  return menu;
}

export function showFileMenu(view: FileExplorerView, file: O.TAbstractFile, position: MenuPosition): void {
  const menu = createMenu(file instanceof TFile && file.extension === 'md' ? file.basename : file.name);
  if (file instanceof TFile) {
    menu.addItem((item) =>
      item
        .setSection('open')
        .setTitle(t('menu.open-tab'))
        .setIcon('lucide-file-plus')
        .onClick(() => void view.openFile(file, 'tab')),
    );
    if (Platform.canSplit) {
      menu.addItem((item) =>
        item
          .setSection('open')
          .setTitle(t('menu.open-split'))
          .setIcon('lucide-separator-vertical')
          .onClick(() => void view.openFile(file, 'split')),
      );
    }
  } else if (file instanceof TFolder) {
    menu.addItem((item) =>
      item
        .setSection('action-primary')
        .setTitle(t('menu.new-note'))
        .setIcon('lucide-square-pen')
        .onClick(() => {
          view.expand(file);
          void view.createNote(file);
        }),
    );
    menu.addItem((item) =>
      item
        .setSection('action-primary')
        .setTitle(t('menu.new-folder'))
        .setIcon('lucide-folder-plus')
        .onClick(() => {
          view.expand(file);
          void view.createFolder(file);
        }),
    );
  }
  menu.addItem((item) =>
    item
      .setSection('action')
      .setTitle(t('menu.duplicate'))
      .setIcon('lucide-copy')
      .onClick(() => void view.duplicate(file)),
  );
  menu.addItem((item) =>
    item
      .setSection('action')
      .setTitle(t(file instanceof TFolder ? 'menu.move-folder' : 'menu.move'))
      .setIcon('lucide-folder-input')
      .onClick(() => view.promptMove([file])),
  );
  menu.addItem((item) =>
    item
      .setSection('info')
      .setTitle(t('menu.copy-path'))
      .setIcon('lucide-clipboard-copy')
      .onClick(() => void view.actions.copyPath(file)),
  );
  if (file instanceof TFile) {
    menu.addItem((item) =>
      item
        .setSection('info')
        .setTitle(t('menu.download'))
        .setIcon('lucide-download')
        .onClick(() => view.actions.download(file)),
    );
  }
  menu.addItem((item) =>
    item
      .setSection('danger')
      .setTitle(t('menu.rename'))
      .setIcon('lucide-pencil')
      .onClick(() => view.startRename(file)),
  );
  menu.addItem((item) =>
    item
      .setSection('danger')
      .setTitle(t('menu.delete'))
      .setIcon('lucide-trash-2')
      .setWarning(true)
      .onClick(() => void view.deleteFiles([file])),
  );
  view.app.workspace.trigger('file-menu', menu, file, MENU_SOURCE, view.leaf);
  view.showMenu(menu, position);
}

export function showFilesMenu(view: FileExplorerView, files: O.TAbstractFile[], position: MenuPosition): void {
  const menu = createMenu(t('menu.items', { count: files.length }));
  menu.addItem((item) =>
    item
      .setSection('action')
      .setTitle(t('menu.move-many', { count: files.length }))
      .setIcon('lucide-folder-input')
      .onClick(() => view.promptMove(files)),
  );
  menu.addItem((item) =>
    item
      .setSection('danger')
      .setTitle(t('menu.delete-many', { count: files.length }))
      .setIcon('lucide-trash-2')
      .setWarning(true)
      .onClick(() => void view.deleteFiles(files)),
  );
  view.app.workspace.trigger('files-menu', menu, files, MENU_SOURCE, view.leaf);
  view.showMenu(menu, position);
}

/** The menu of the empty space below the rows: what can be made at the top of the vault. */
export function showRootMenu(view: FileExplorerView, position: MenuPosition): void {
  const root = view.app.vault.getRoot();
  const menu = new Menu();
  menu.addSections(SECTIONS);
  menu.addItem((item) =>
    item
      .setSection('action-primary')
      .setTitle(t('menu.new-note'))
      .setIcon('lucide-square-pen')
      .onClick(() => void view.createNote(root)),
  );
  menu.addItem((item) =>
    item
      .setSection('action-primary')
      .setTitle(t('menu.new-folder'))
      .setIcon('lucide-folder-plus')
      .onClick(() => void view.createFolder(root)),
  );
  view.showMenu(menu, position);
}

export function showSortMenu(view: FileExplorerView, position: MenuPosition): void {
  // No item has an icon: the titles start at the menu's edge, the check mark stays on the right.
  const menu = new Menu().setNoIcon();
  // Pairs: name, modified, created.
  menu.addSections(['name', 'modified', 'created']);
  const sections = ['name', 'name', 'modified', 'modified', 'created', 'created'];
  SORT_ORDERS.forEach((order: SortOrder, index) => {
    menu.addItem((item) =>
      item
        .setSection(sections[index] as string)
        .setTitle(t(`sort.${order}` as StringKey))
        .setChecked(view.sortOrder === order)
        .onClick(() => view.setSortOrder(order)),
    );
  });
  view.showMenu(menu, position);
}
