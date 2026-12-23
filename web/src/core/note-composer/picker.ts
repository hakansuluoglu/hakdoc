import { prepareFuzzySearch, renderResults, SuggestModal } from '@obsidian';
import type * as O from 'obsidian';
import { t } from './strings';

export type TargetChoice = { kind: 'create'; name: string } | { kind: 'file'; file: O.TFile; match: O.SearchResult | null };

export interface TargetPickerOptions {
  /** The note that is being merged or extracted from: never offered. */
  exclude: O.TFile;
  /** Offer a new note named after the typed text. */
  allowCreate: boolean;
  placeholder: string;
  /** Text the field starts with, selected so typing replaces it. */
  initialQuery?: string;
  /** Verb of the Enter hint, for example "to merge". */
  chooseHint: string;
  onChoose(choice: TargetChoice): void;
}

function pathWithoutExtension(file: O.TFile): string {
  return file.path.slice(0, file.path.length - file.extension.length - 1);
}

/** The prompt that asks which note a merge or an extraction goes to. */
export class TargetPicker extends SuggestModal<TargetChoice> {
  private readonly options: TargetPickerOptions;
  private readonly files: O.TFile[];

  constructor(app: O.App, options: TargetPickerOptions) {
    super(app);
    this.options = options;
    // Recently opened notes first: the note to merge into is usually one the user just looked at.
    const recent = new Map(app.workspace.getLastOpenFiles().map((path, index) => [path, index]));
    this.files = app.vault
      .getMarkdownFiles()
      .filter((file) => file !== options.exclude)
      .sort((a, b) => (recent.get(a.path) ?? Infinity) - (recent.get(b.path) ?? Infinity) || a.path.localeCompare(b.path));
    this.emptyStateText = t('picker.empty');
    this.setPlaceholder(options.placeholder);
    this.inputEl.setAttribute('aria-label', options.placeholder);
    this.inputEl.setAttribute('dir', 'auto');
    const instructions: O.Instruction[] = [
      { command: '↑↓', purpose: t('picker.navigate') },
      { command: '↵', purpose: options.chooseHint },
    ];
    if (options.allowCreate) {
      instructions.push({ command: 'shift ↵', purpose: t('picker.createKey') });
      this.scope.register(['Shift'], 'Enter', (evt) => {
        const name = this.inputEl.value.trim();
        if (name !== '') this.selectSuggestion({ kind: 'create', name }, evt);
        return false;
      });
    }
    instructions.push({ command: 'esc', purpose: t('picker.dismiss') });
    this.setInstructions(instructions);
  }

  onOpen(): void {
    if (this.options.initialQuery) {
      this.inputEl.value = this.options.initialQuery;
      this.inputEl.select();
    }
  }

  getSuggestions(query: string): TargetChoice[] {
    const text = query.trim();
    if (text === '') return this.files.map((file) => ({ kind: 'file', file, match: null }));
    const search = prepareFuzzySearch(text);
    const matches: Array<{ kind: 'file'; file: O.TFile; match: O.SearchResult }> = [];
    for (const file of this.files) {
      const match = search(pathWithoutExtension(file));
      if (match) matches.push({ kind: 'file', file, match });
    }
    matches.sort((a, b) => b.match.score - a.match.score);
    if (!this.options.allowCreate) return matches;
    const lower = text.toLowerCase().replace(/\.md$/, '');
    const exact = matches.findIndex((entry) => entry.file.basename.toLowerCase() === lower || pathWithoutExtension(entry.file).toLowerCase() === lower);
    // A name that is already a note selects that note; any other name offers a new note first.
    if (exact !== -1) return [matches[exact] as TargetChoice, ...matches.filter((_entry, index) => index !== exact)];
    return [{ kind: 'create', name: text }, ...matches];
  }

  renderSuggestion(choice: TargetChoice, el: HTMLElement): void {
    el.addClass('mod-complex');
    const titleEl = el.createDiv('suggestion-content').createDiv({ cls: 'suggestion-title', attr: { dir: 'auto' } });
    if (choice.kind === 'create') {
      titleEl.setText(choice.name);
      el.createDiv('suggestion-aux').createSpan({ cls: 'suggestion-flair', text: t('picker.create') });
      return;
    }
    const text = pathWithoutExtension(choice.file);
    if (choice.match) renderResults(titleEl, text, choice.match);
    else titleEl.setText(text);
  }

  onChooseSuggestion(choice: TargetChoice): void {
    this.options.onChoose(choice);
  }
}
