import type { App, Instruction, PaneType, TFile } from 'obsidian';
import { Keymap, Notice, Platform, SuggestModal, parseFrontMatterAliases, renderMatches, setIcon } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import {
  existingFilePath,
  pathToCreate,
  rank,
  rankHeadings,
  splitHeadingQuery,
  type Candidate,
  type HeadingCandidate,
  type Ranked,
  type RankedHeading,
} from './rank';
import { t } from './strings';

export interface SwitcherOptions {
  showExistingOnly?: boolean;
  showAttachments?: boolean;
  showAllFileTypes?: boolean;
}

export type SwitcherItem =
  | { type: 'entry'; ranked: Ranked }
  | { type: 'heading'; ranked: RankedHeading }
  | { type: 'create'; path: string };

/** Rows on screen at once. More would only be scrolled past: a sharper query is faster than scrolling. */
const MAX_ROWS = 50;
/** Files whose headings are listed for `name#heading`. */
const HEADING_FILES = 8;
/** Extensions that are notes in their own right and always listed. */
const NOTE_EXTENSIONS = new Set(['md', 'canvas', 'base']);

function withoutMd(path: string): string {
  return path.toLowerCase().endsWith('.md') ? path.slice(0, -3) : path;
}

export class QuickSwitcherModal extends SuggestModal<SwitcherItem> {
  private readonly options: SwitcherOptions;
  private readonly candidates: Candidate[];

  constructor(app: App, options: SwitcherOptions) {
    super(app);
    this.options = options;
    // The base class would cut the list after the rows were built; the cut happens while ranking.
    this.limit = 0;
    this.candidates = this.collect();
    this.emptyStateText = t('empty');

    // `mod-find-prompt`: the phone sheet of styles/core/find-prompt.css.
    this.containerEl.addClasses(['mod-quick-switcher', 'mod-find-prompt']);
    this.modalEl.addClasses(['mod-quick-switcher', 'mod-find-prompt']);
    this.modalEl.setAttribute('aria-label', t('name'));
    this.inputEl.setAttribute('aria-label', t('inputLabel'));
    this.inputEl.setAttribute('aria-autocomplete', 'list');
    // What is typed decides its own direction.
    this.inputEl.setAttribute('dir', 'auto');
    this.inputEl.setAttribute('enterkeyhint', 'go');
    this.clearButtonEl.setAttribute('aria-label', t('clear'));
    this.setPlaceholder(t('placeholder'));
    this.setInstructions(this.instructions());
    // Shown on the phone profile only (styles/core/find-prompt.css).
    const cancelEl = this.ctaEl.createEl('button', { cls: 'prompt-cancel-button', text: t('cancel'), attr: { type: 'button' } });
    cancelEl.addEventListener('click', () => this.close());

    // Enter with modifiers: the list itself only takes the bare key.
    const choose = (evt: KeyboardEvent): false => {
      this.selectActiveSuggestion(evt);
      return false;
    };
    this.scope.register(['Mod'], 'Enter', choose);
    this.scope.register(['Mod', 'Alt'], 'Enter', choose);
    this.scope.register(['Shift'], 'Enter', (evt) => {
      this.createFromQuery(evt);
      return false;
    });
    this.scope.register([], 'Tab', () => {
      this.completeFromSelection();
      return false;
    });
  }

  // --- Candidates -------------------------------------------------------------------------------

  private accepts(file: TFile): boolean {
    const extension = file.extension.toLowerCase();
    if (NOTE_EXTENSIONS.has(extension)) return true;
    if (this.options.showAllFileTypes) return true;
    if (this.options.showAttachments === false) return false;
    return asInternal(this.app).viewRegistry.isExtensionRegistered(extension);
  }

  private collect(): Candidate[] {
    const { vault, metadataCache, workspace } = this.app;
    const cache = asInternal(this.app).metadataCache;
    const recency = new Map<string, number>();
    workspace.getLastOpenFiles().forEach((path, index) => {
      if (!recency.has(path)) recency.set(path, index);
    });
    // The file on screen is not in the list of last opened files until another one replaces it.
    const active = workspace.getActiveFile();
    const out: Candidate[] = [];
    for (const file of vault.getFiles()) {
      if (!this.accepts(file)) continue;
      const text = file.extension === 'md' ? file.path.slice(0, -3) : file.path;
      const recent = file === active ? -1 : recency.get(file.path);
      const ignored = cache.isUserIgnored?.(file.path) === true;
      const mtime = file.stat.mtime;
      out.push({ kind: 'file', path: file.path, text, nameStart: text.lastIndexOf('/') + 1, recency: recent, ignored, mtime });
      if (file.extension !== 'md') continue;
      const aliases = parseFrontMatterAliases(metadataCache.getFileCache(file)?.frontmatter ?? null);
      for (const alias of aliases ?? []) {
        if (typeof alias !== 'string' || alias.trim() === '') continue;
        out.push({ kind: 'alias', path: file.path, text: alias, nameStart: 0, recency: recent, ignored, mtime });
      }
    }
    if (!this.options.showExistingOnly) {
      const missing = new Set<string>();
      for (const links of Object.values(metadataCache.unresolvedLinks ?? {})) {
        for (const linkpath of Object.keys(links)) missing.add(withoutMd(linkpath));
      }
      for (const linkpath of missing) {
        if (linkpath !== '') out.push({ kind: 'unresolved', path: linkpath, text: linkpath, nameStart: linkpath.lastIndexOf('/') + 1, mtime: 0 });
      }
    }
    return out;
  }

  // --- Suggestions ------------------------------------------------------------------------------

  getSuggestions(query: string): SwitcherItem[] {
    const headingQuery = splitHeadingQuery(query);
    if (headingQuery) {
      this.emptyStateText = t('emptyHeadings');
      return this.headingSuggestions(headingQuery.file, headingQuery.heading);
    }
    this.emptyStateText = this.candidates.length === 0 ? t('emptyVault') : t('empty');
    const items: SwitcherItem[] = rank(query, this.candidates, MAX_ROWS).map((ranked) => ({ type: 'entry', ranked }));
    const path = this.creatablePath(query);
    if (path) items.push({ type: 'create', path });
    return items;
  }

  private headingSuggestions(fileQuery: string, headingQuery: string): SwitcherItem[] {
    const { vault, metadataCache, workspace } = this.app;
    let files: TFile[];
    if (fileQuery === '') {
      const active = workspace.getActiveFile();
      files = active && active.extension === 'md' ? [active] : vault.getMarkdownFiles();
    } else {
      const notes = this.candidates.filter((candidate) => candidate.kind !== 'unresolved' && candidate.path.endsWith('.md'));
      const seen = new Set<string>();
      files = [];
      for (const { candidate } of rank(fileQuery, notes, HEADING_FILES * 2)) {
        if (seen.has(candidate.path) || files.length >= HEADING_FILES) continue;
        seen.add(candidate.path);
        const file = vault.getFileByPath(candidate.path);
        if (file) files.push(file);
      }
    }
    const headings: HeadingCandidate[] = [];
    files.forEach((file, fileRank) => {
      for (const heading of metadataCache.getFileCache(file)?.headings ?? []) {
        headings.push({
          path: file.path,
          fileText: withoutMd(file.path),
          heading: heading.heading,
          level: heading.level,
          line: heading.position.start.line,
          // With no file named, every note is as good as the next.
          fileRank: fileQuery === '' ? 0 : fileRank,
        });
      }
    });
    return rankHeadings(headingQuery, headings, MAX_ROWS).map((ranked) => ({ type: 'heading', ranked }));
  }

  /** The path Shift+Enter (or the last row) would create, unless that note exists or the name is unusable. */
  private creatablePath(query: string): string | null {
    if (query.trim() === '') return null;
    const { vault, fileManager, workspace } = this.app;
    const folder = fileManager.getNewFileParent(workspace.getActiveFile()?.path ?? '');
    const path = pathToCreate(query, folder.path);
    if (!path) return null;
    if (vault.getAbstractFileByPath(path) || existingFilePath(path, this.candidates)) return null;
    return path;
  }

  // --- Rows -------------------------------------------------------------------------------------

  renderSuggestion(item: SwitcherItem, el: HTMLElement): void {
    el.addClass('mod-complex');
    const contentEl = el.createDiv('suggestion-content');
    const titleEl = contentEl.createDiv({ cls: 'suggestion-title', attr: { dir: 'auto' } });

    if (item.type === 'create') {
      el.addClass('mod-create');
      const text = withoutMd(item.path);
      const at = text.lastIndexOf('/') + 1;
      titleEl.setText(text.slice(at));
      contentEl.createDiv({ cls: 'suggestion-note', text: at > 0 ? `${t('createNote')} · ${text.slice(0, at - 1)}` : t('createNote') });
      this.flair(el, 'lucide-file-plus', t('createHint'));
      return;
    }

    if (item.type === 'heading') {
      const { candidate, matches } = item.ranked;
      titleEl.createSpan({ cls: 'suggestion-prefix', text: '#'.repeat(candidate.level) });
      renderMatches(titleEl, candidate.heading, matches);
      contentEl.createDiv({ cls: 'suggestion-note', text: candidate.fileText, attr: { dir: 'auto' } });
      el.createDiv('suggestion-aux').createSpan({ cls: 'suggestion-flair', text: t('headingLevel', { level: candidate.level }) });
      return;
    }

    const { candidate, matches } = item.ranked;
    if (candidate.kind === 'alias') {
      renderMatches(titleEl, candidate.text, matches);
      contentEl.createDiv({ cls: 'suggestion-note', text: withoutMd(candidate.path), attr: { dir: 'auto' } });
      this.flair(el, 'lucide-forward', t('alias'));
      return;
    }
    renderMatches(titleEl, candidate.text.slice(candidate.nameStart), matches, -candidate.nameStart);
    if (candidate.nameStart > 0) {
      const noteEl = contentEl.createDiv({ cls: 'suggestion-note', attr: { dir: 'auto' } });
      renderMatches(noteEl, candidate.text.slice(0, candidate.nameStart - 1), matches);
    }
    if (candidate.kind === 'unresolved') {
      el.addClass('mod-unresolved');
      this.flair(el, 'lucide-file-plus', t('unresolved'));
    }
  }

  private flair(rowEl: HTMLElement, icon: string, label: string): void {
    const flairEl = rowEl.createDiv('suggestion-aux').createSpan({ cls: 'suggestion-flair', attr: { 'aria-label': label, role: 'img' } });
    setIcon(flairEl, icon);
  }

  private instructions(): Instruction[] {
    const mod = Platform.isMacOS ? '⌘' : 'ctrl';
    const alt = Platform.isMacOS ? '⌥' : 'alt';
    const list: Instruction[] = [
      { command: '↑↓', purpose: t('instructNavigate') },
      { command: '↵', purpose: t('instructOpen') },
      { command: `${mod} ↵`, purpose: t('instructNewTab') },
    ];
    if (Platform.canSplit) list.push({ command: `${mod} ${alt} ↵`, purpose: t('instructSplit') });
    list.push(
      { command: 'shift ↵', purpose: t('instructCreate') },
      { command: 'tab', purpose: t('instructComplete') },
      { command: 'esc', purpose: t('instructDismiss') },
    );
    return list;
  }

  // --- Choosing ---------------------------------------------------------------------------------

  onChooseSuggestion(item: SwitcherItem, evt: MouseEvent | KeyboardEvent): void {
    const pane = Keymap.isModEvent(evt);
    if (item.type === 'create') {
      void this.create(item.path, pane);
      return;
    }
    if (item.type === 'heading') {
      const file = this.app.vault.getFileByPath(item.ranked.candidate.path);
      if (file) void this.openFile(file, pane, { line: item.ranked.candidate.line });
      else this.gone(item.ranked.candidate.fileText);
      return;
    }
    const { candidate } = item.ranked;
    if (candidate.kind === 'unresolved') {
      // The same thing a click on the unresolved link does: the note is created where new notes go.
      void this.app.workspace.openLinkText(candidate.path, this.app.workspace.getActiveFile()?.path ?? '', pane).catch((error) => this.fail(candidate.path, error));
      return;
    }
    const file = this.app.vault.getFileByPath(candidate.path);
    if (file) void this.openFile(file, pane);
    else this.gone(withoutMd(candidate.path));
  }

  /** The list is as old as the prompt: a file can have been deleted or renamed elsewhere since. */
  private gone(name: string): void {
    new Notice(t('missingFile', { name }));
  }

  private async openFile(file: TFile, pane: PaneType | boolean, eState?: Record<string, unknown>): Promise<void> {
    const leaf = this.app.workspace.getLeaf(pane);
    await leaf.openFile(file, eState ? { eState } : undefined);
  }

  /** Shift+Enter: the note named by the query, whatever is selected. */
  private createFromQuery(evt: KeyboardEvent): void {
    const query = this.inputEl.value;
    if (query.trim() === '' || splitHeadingQuery(query)) return;
    const { vault, fileManager, workspace } = this.app;
    const folder = fileManager.getNewFileParent(workspace.getActiveFile()?.path ?? '');
    const path = pathToCreate(query, folder.path);
    if (!path) {
      new Notice(t('invalidName'));
      return;
    }
    this.close();
    // Asking to create a note that is there opens it; a second copy with a counter helps nobody.
    // That holds for another spelling of its name too (`welcome` when there is `Welcome`).
    const existing = vault.getFileByPath(path) ?? vault.getFileByPath(existingFilePath(path, this.candidates) ?? '');
    if (existing) void this.openFile(existing, Keymap.isModEvent(evt) && !evt.shiftKey);
    else void this.create(path, false);
  }

  private async create(path: string, pane: PaneType | boolean): Promise<void> {
    try {
      const file = await this.app.fileManager.createNewNote({ parent: this.app.vault.getRoot(), name: withoutMd(path) });
      await this.openFile(file, pane);
    } catch (error) {
      this.fail(withoutMd(path), error);
    }
  }

  private fail(name: string, error: unknown): void {
    console.error(error);
    new Notice(t('failedCreate', { name }));
  }

  /** Tab: the selected row's name goes into the field, ready for `#` or for typing on. */
  private completeFromSelection(): void {
    const item = this.chooser.values[this.chooser.selectedItem];
    if (!item) return;
    let text: string;
    if (item.type === 'create') return;
    if (item.type === 'heading') text = `${item.ranked.candidate.fileText}#${item.ranked.candidate.heading}`;
    else text = item.ranked.candidate.kind === 'alias' ? withoutMd(item.ranked.candidate.path) : item.ranked.candidate.text;
    if (this.inputEl.value === text) return;
    this.inputEl.value = text;
    this.updateSuggestions();
  }
}
