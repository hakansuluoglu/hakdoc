// Suggestions for a settings field that holds a vault path: folders, or files of some extensions.
import { AbstractInputSuggest, prepareFuzzySearch, TFile, TFolder } from '@obsidian';
import type { App, TAbstractFile } from 'obsidian';

export type PathKind = 'folder' | 'file';

/** Paths of the wanted kind that match `query`, best match first; all of them, by path, for an empty query. */
export function matchPaths(paths: string[], query: string, limit: number = 100): string[] {
  const text = query.trim();
  if (text === '') return paths.slice().sort((a, b) => a.localeCompare(b)).slice(0, limit);
  const search = prepareFuzzySearch(text);
  const scored: Array<{ path: string; score: number }> = [];
  for (const path of paths) {
    const result = search(path);
    if (result) scored.push({ path, score: result.score });
  }
  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return scored.slice(0, limit).map((entry) => entry.path);
}

export class PathSuggest extends AbstractInputSuggest<string> {
  private readonly kind: PathKind;
  private readonly extensions: string[] | null;
  private readonly inputEl: HTMLInputElement;

  constructor(app: App, inputEl: HTMLInputElement, kind: PathKind, extensions: string[] | null = null) {
    super(app, inputEl);
    this.kind = kind;
    this.extensions = extensions;
    this.inputEl = inputEl;
    inputEl.setAttribute('autocapitalize', 'off');
    inputEl.setAttribute('autocorrect', 'off');
    inputEl.setAttribute('spellcheck', 'false');
  }

  protected getSuggestions(query: string): string[] {
    const paths: string[] = [];
    for (const entry of this.app.vault.getAllLoadedFiles() as TAbstractFile[]) {
      if (this.kind === 'folder') {
        if (entry instanceof TFolder && !entry.isRoot()) paths.push(entry.path);
      } else if (entry instanceof TFile && (!this.extensions || this.extensions.includes(entry.extension))) {
        paths.push(entry.path);
      }
    }
    return matchPaths(paths, query, this.limit);
  }

  renderSuggestion(value: string, el: HTMLElement): void {
    el.setText(value);
    el.setAttribute('dir', 'auto');
  }

  selectSuggestion(value: string, evt: MouseEvent | KeyboardEvent): void {
    this.setValue(value);
    // The field's own change handler listens for `input`; the popup re-queries on it, so close afterwards.
    this.inputEl.dispatchEvent(new Event('input'));
    this.close();
    super.selectSuggestion(value, evt);
  }
}
