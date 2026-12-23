import { FuzzySuggestModal } from '@obsidian';
import type * as O from 'obsidian';
import { t } from './strings';

/** The prompt that lists the templates of the template folder. */
export class TemplatePicker extends FuzzySuggestModal<O.TFile> {
  private readonly files: O.TFile[];
  private readonly folderPath: string;
  private readonly onChoose: (file: O.TFile) => void;

  constructor(app: O.App, files: O.TFile[], folderPath: string, onChoose: (file: O.TFile) => void) {
    super(app);
    this.files = files;
    this.folderPath = folderPath;
    this.onChoose = onChoose;
    this.emptyStateText = t('picker.empty');
    this.setPlaceholder(t('picker.placeholder'));
    this.inputEl.setAttribute('aria-label', t('picker.placeholder'));
    this.setInstructions([
      { command: '↑↓', purpose: t('picker.navigate') },
      { command: '↵', purpose: t('picker.insert') },
      { command: 'esc', purpose: t('picker.dismiss') },
    ]);
  }

  getItems(): O.TFile[] {
    return this.files;
  }

  /** The path below the template folder, without the extension. */
  getItemText(file: O.TFile): string {
    const relative = file.path.slice(this.folderPath.length + 1);
    return relative.slice(0, relative.length - file.extension.length - 1);
  }

  onChooseItem(file: O.TFile): void {
    this.onChoose(file);
  }
}
