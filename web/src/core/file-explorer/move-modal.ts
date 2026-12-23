// "Move to…": picking a destination folder from a searchable list. This is how files are moved
// without a mouse, and the only way on a phone.
import { FuzzySuggestModal, TFolder } from '@obsidian';
import type * as O from 'obsidian';
import type { App } from 'obsidian';
import { compareNames } from './sort';
import { t } from './strings';

export class MoveModal extends FuzzySuggestModal<O.TFolder> {
  private files: O.TAbstractFile[];
  private choose: (folder: O.TFolder) => void;

  constructor(app: App, files: O.TAbstractFile[], choose: (folder: O.TFolder) => void) {
    super(app);
    this.files = files;
    this.choose = choose;
    this.modalEl.addClass('mod-move-file');
    this.setPlaceholder(t('move.placeholder'));
    this.emptyStateText = t('move.empty');
    this.setInstructions([
      { command: '↑↓', purpose: t('move.instruction.navigate') },
      { command: '↵', purpose: t('move.instruction.move') },
      { command: 'esc', purpose: t('move.instruction.dismiss') },
    ]);
  }

  /** Every folder the items can go to: not where they all are already, not into themselves. */
  getItems(): O.TFolder[] {
    const folders: O.TFolder[] = [];
    const moved = this.files.filter((file): file is O.TFolder => file instanceof TFolder);
    const visit = (folder: O.TFolder): void => {
      if (moved.includes(folder)) return;
      if (this.files.some((file) => file.parent !== folder)) folders.push(folder);
      for (const child of folder.children) if (child instanceof TFolder) visit(child);
    };
    visit(this.app.vault.getRoot());
    return folders.sort((a, b) => (a.path === '/' ? -1 : b.path === '/' ? 1 : compareNames(a.path, b.path)));
  }

  getItemText(folder: O.TFolder): string {
    return folder.path === '/' ? t('move.root') : folder.path;
  }

  onChooseItem(folder: O.TFolder): void {
    this.choose(folder);
  }
}
