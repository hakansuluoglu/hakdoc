import type { App, ViewStateResult, WorkspaceLeaf } from 'obsidian';
import { Menu, Notice, Platform, Setting, View, debounce, setIcon } from '@obsidian';
import { SORT_ORDERS, SearchRun, type SortOrder, type TextStore } from './engine';
import { SearchResultList } from './results';
import { t, type SearchString } from './strings';

export const SEARCH_VIEW_TYPE = 'search';

/** The view state as the layout file stores it (design/compat/vault-format.md §1.6). */
export interface SearchViewState {
  query: string;
  matchingCase: boolean;
  explainSearch: boolean;
  collapseAll: boolean;
  extraContext: boolean;
  sortOrder: SortOrder;
}

export interface SearchViewHost {
  store: TextStore;
  history(): string[];
  remember(query: string): void;
  clearHistory(): void;
}

const SORT_LABELS: Record<SortOrder, SearchString> = {
  alphabetical: 'sortAlphabetical',
  alphabeticalReverse: 'sortAlphabeticalReverse',
  byModifiedTime: 'sortByModifiedTime',
  byModifiedTimeReverse: 'sortByModifiedTimeReverse',
  byCreatedTime: 'sortByCreatedTime',
  byCreatedTimeReverse: 'sortByCreatedTimeReverse',
};

/** What a tap on a search option puts into the field. */
const OPTIONS: Array<{ insert: string; label: SearchString }> = [
  { insert: 'path:', label: 'optionPath' },
  { insert: 'file:', label: 'optionFile' },
  { insert: 'tag:#', label: 'optionTag' },
  { insert: 'line:(', label: 'optionLine' },
  { insert: 'section:(', label: 'optionSection' },
  { insert: 'task:', label: 'optionTask' },
  { insert: '[', label: 'optionProperty' },
];

/** Typing pauses this long before a search starts. */
const TYPING_DELAY = 180;
/** A changed file is reflected after this long, so a burst of saves costs one search. */
const REFRESH_DELAY = 500;

function buttonLike(el: HTMLElement, run: (evt: MouseEvent | KeyboardEvent) => void): void {
  el.setAttribute('role', 'button');
  el.setAttribute('tabindex', '0');
  el.addEventListener('click', (evt) => run(evt));
  el.addEventListener('keydown', (evt) => {
    if (evt.target !== el || evt.isComposing || (evt.key !== 'Enter' && evt.key !== ' ')) return;
    evt.preventDefault();
    run(evt);
  });
}

export class SearchView extends View {
  private readonly host: SearchViewHost;
  private state: SearchViewState = { query: '', matchingCase: false, explainSearch: false, collapseAll: false, extraContext: false, sortOrder: 'alphabetical' };

  inputEl!: HTMLInputElement;
  private matchCaseEl!: HTMLElement;
  private settingsEl!: HTMLElement;
  private infoEl!: HTMLElement;
  private paramsEl!: HTMLElement;
  private resultsInfoEl!: HTMLElement;
  private countEl!: HTMLElement;
  private sortEl!: HTMLSelectElement;
  private resultsEl!: HTMLElement;
  private collapseToggle: { setValue(value: boolean): unknown } | null = null;
  private contextToggle: { setValue(value: boolean): unknown } | null = null;
  private list!: SearchResultList;
  /** A file changed while the view was not on screen. */
  private stale = false;
  private readonly searchSoon = debounce(() => this.search(false), TYPING_DELAY, true);
  private readonly refreshSoon = debounce(() => this.refresh(), REFRESH_DELAY, true);

  constructor(leaf: WorkspaceLeaf, host: SearchViewHost) {
    super(leaf);
    this.host = host;
    this.icon = 'lucide-search';
    this.navigation = false;
    this.build();
  }

  getViewType(): string {
    return SEARCH_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t('viewTitle');
  }

  // --- DOM -------------------------------------------------------------------------------------

  private build(): void {
    const root = this.containerEl;
    const rowEl = root.createDiv('search-row');
    const inputContainerEl = rowEl.createDiv('search-input-container global-search-input-container');
    this.inputEl = inputContainerEl.createEl('input', {
      type: 'search',
      attr: { enterkeyhint: 'search', spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off', dir: 'auto', placeholder: t('placeholder'), 'aria-label': t('inputLabel') },
    });
    const clearEl = inputContainerEl.createDiv({ cls: 'search-input-clear-button', attr: { 'aria-label': t('clear') } });
    buttonLike(clearEl, () => {
      this.setQuery('');
      this.inputEl.focus();
    });
    this.matchCaseEl = inputContainerEl.createDiv({ cls: 'input-right-decorator clickable-icon', attr: { 'aria-label': t('matchCase'), 'aria-pressed': 'false' } });
    setIcon(this.matchCaseEl, 'lucide-case-sensitive');
    buttonLike(this.matchCaseEl, () => this.update({ matchingCase: !this.state.matchingCase }));

    this.settingsEl = rowEl.createDiv({ cls: 'clickable-icon', attr: { 'aria-label': t('settings'), 'aria-expanded': 'false' } });
    setIcon(this.settingsEl, 'lucide-sliders-horizontal');
    buttonLike(this.settingsEl, () => this.toggleParams());

    this.infoEl = root.createDiv('search-info-container');

    this.paramsEl = root.createDiv('search-params');
    this.paramsEl.hide();
    new Setting(this.paramsEl).setName(t('collapse')).addToggle((toggle) => {
      this.collapseToggle = toggle;
      toggle.toggleEl.setAttribute('aria-label', t('collapse'));
      toggle.setValue(this.state.collapseAll).onChange((value) => this.update({ collapseAll: value }));
    });
    new Setting(this.paramsEl).setName(t('moreContext')).addToggle((toggle) => {
      this.contextToggle = toggle;
      toggle.toggleEl.setAttribute('aria-label', t('moreContext'));
      toggle.setValue(this.state.extraContext).onChange((value) => this.update({ extraContext: value }));
    });

    this.resultsInfoEl = root.createDiv('search-results-info');
    const countButtonEl = this.resultsInfoEl.createDiv({ cls: 'clickable-icon search-results-result-count', attr: { 'aria-label': t('resultOptions'), 'aria-haspopup': 'menu' } });
    this.countEl = countButtonEl.createSpan();
    setIcon(countButtonEl.createDiv('more-options-icon'), 'lucide-more-horizontal');
    buttonLike(countButtonEl, (evt) => this.showResultMenu(evt, countButtonEl));
    this.sortEl = this.resultsInfoEl.createEl('select', { cls: 'dropdown', attr: { 'aria-label': t('sortLabel') } });
    for (const order of SORT_ORDERS) this.sortEl.createEl('option', { value: order, text: t(SORT_LABELS[order]) });
    this.sortEl.addEventListener('change', () => this.update({ sortOrder: this.sortEl.value as SortOrder }));

    const resultsEl = root.createDiv('search-result-container mod-global-search node-insert-event');
    this.resultsEl = resultsEl;
    this.list = new SearchResultList(this.app, resultsEl, {
      collapseAll: () => this.state.collapseAll,
      extraContext: () => this.state.extraContext,
      onChange: () => this.renderInfo(),
    });

    this.inputEl.addEventListener('input', () => {
      this.state.query = this.inputEl.value;
      this.renderInfo();
      // An emptied field shows the options at once; a query waits for the typing to pause.
      if (this.inputEl.value.trim() === '') this.search(false);
      else this.searchSoon();
      this.app.workspace.requestSaveLayout();
    });
    this.inputEl.addEventListener('keydown', (evt) => {
      if (evt.isComposing) return;
      if (evt.key === 'Enter') {
        evt.preventDefault();
        this.searchSoon.cancel();
        this.search(false);
        this.host.remember(this.state.query);
        // A phone gives the screen back to the results.
        if (Platform.isPhone) this.inputEl.blur();
      } else if (evt.key === 'ArrowDown') {
        const first = resultsEl.querySelector<HTMLElement>('.search-result-file-title');
        if (first) {
          evt.preventDefault();
          first.focus();
        }
      }
    });
    // A result that was opened means the query was worth keeping.
    resultsEl.addEventListener('click', () => this.host.remember(this.state.query));
  }

  private toggleParams(): void {
    const show = !this.paramsEl.isShown();
    this.paramsEl.toggle(show);
    this.settingsEl.toggleClass('is-active', show);
    this.settingsEl.setAttribute('aria-expanded', String(show));
  }

  // --- State -----------------------------------------------------------------------------------

  getState(): Record<string, unknown> {
    return { ...this.state };
  }

  async setState(state: unknown, _result: ViewStateResult): Promise<void> {
    const given = (state && typeof state === 'object' ? state : {}) as Partial<SearchViewState>;
    const next: SearchViewState = { ...this.state };
    if (typeof given.query === 'string') next.query = given.query;
    if (typeof given.matchingCase === 'boolean') next.matchingCase = given.matchingCase;
    // Not offered here, but a layout written elsewhere keeps its value.
    if (typeof given.explainSearch === 'boolean') next.explainSearch = given.explainSearch;
    if (typeof given.collapseAll === 'boolean') next.collapseAll = given.collapseAll;
    if (typeof given.extraContext === 'boolean') next.extraContext = given.extraContext;
    if (typeof given.sortOrder === 'string' && SORT_ORDERS.includes(given.sortOrder as SortOrder)) next.sortOrder = given.sortOrder as SortOrder;
    this.state = next;
    this.syncControls();
    this.search(false);
  }

  private syncControls(): void {
    if (this.inputEl.value !== this.state.query) this.inputEl.value = this.state.query;
    this.matchCaseEl.toggleClass('is-active', this.state.matchingCase);
    this.matchCaseEl.setAttribute('aria-pressed', String(this.state.matchingCase));
    this.sortEl.value = this.state.sortOrder;
    this.collapseToggle?.setValue(this.state.collapseAll);
    this.contextToggle?.setValue(this.state.extraContext);
  }

  private update(change: Partial<SearchViewState>): void {
    const before = this.state;
    this.state = { ...before, ...change };
    this.syncControls();
    this.app.workspace.requestSaveLayout();
    if (before.matchingCase !== this.state.matchingCase || before.sortOrder !== this.state.sortOrder) this.search(false);
    else if (before.collapseAll !== this.state.collapseAll || before.extraContext !== this.state.extraContext) this.list.rerender();
  }

  getQuery(): string {
    return this.state.query;
  }

  /** Puts a query into the field and runs it. */
  setQuery(query: string): void {
    this.state.query = query;
    this.inputEl.value = query;
    this.searchSoon.cancel();
    this.search(false);
    this.app.workspace.requestSaveLayout();
  }

  focusInput(): void {
    if (this.inputEl.ownerDocument.activeElement === this.inputEl) return;
    this.inputEl.focus();
    this.inputEl.select();
  }

  /** The pane was made active: with a keyboard at hand the field is where typing should go. */
  setEphemeralState(state: unknown): void {
    if (state && typeof state === 'object' && (state as { focus?: unknown }).focus && matchMedia('(pointer: fine)').matches) this.focusInput();
  }

  // --- Searching -------------------------------------------------------------------------------

  private search(keepScroll: boolean): void {
    this.stale = false;
    if (this.state.query.trim() === '') {
      this.list.show(null);
      this.renderInfo();
      return;
    }
    const list = this.list;
    const run: SearchRun = new SearchRun(
      this.app,
      this.host.store,
      { query: this.state.query, matchCase: this.state.matchingCase, sortOrder: this.state.sortOrder },
      () => {
        if (!run.cancelled) list.update();
      },
    );
    list.show(run, keepScroll);
    this.renderInfo();
    void run.start().catch((error) => console.error(error));
  }

  /** The same query again, because the vault changed. */
  private refresh(): void {
    if (this.state.query.trim() === '') return;
    // Not on screen: no reason to search now. The next time the view is shown it catches up.
    if (!this.containerEl.isShown() || this.containerEl.offsetParent === null) {
      this.stale = true;
      return;
    }
    this.search(true);
  }

  onResize(): void {
    if (this.stale && this.containerEl.offsetParent !== null) this.refresh();
  }

  protected async onOpen(): Promise<void> {
    const { vault, metadataCache } = this.app;
    const changed = (): void => {
      this.refreshSoon();
    };
    this.registerEvent(vault.on('create', changed));
    this.registerEvent(vault.on('modify', changed));
    this.registerEvent(vault.on('delete', changed));
    this.registerEvent(vault.on('rename', changed));
    this.registerEvent(metadataCache.on('changed', changed));
    // Coming back on screen (a drawer that opens, a tab that is chosen): catch up with what
    // changed meanwhile. Observed directly, so it does not depend on who shows the pane.
    if (typeof IntersectionObserver === 'function') {
      const observer = new IntersectionObserver((entries) => {
        if (this.stale && entries.some((entry) => entry.isIntersecting)) this.refresh();
      });
      observer.observe(this.containerEl);
      this.register(() => observer.disconnect());
    }
    this.syncControls();
    this.renderInfo();
  }

  protected async onClose(): Promise<void> {
    this.searchSoon.cancel();
    this.refreshSoon.cancel();
    this.list.destroy();
  }

  // --- Info line, options, menu ----------------------------------------------------------------

  private renderInfo(): void {
    const empty = this.state.query.trim() === '';
    this.resultsInfoEl.toggle(!empty);
    // With nothing typed the options take the place of the list.
    this.resultsEl.toggle(!empty);
    this.infoEl.empty();
    if (empty) {
      this.renderOptions();
      return;
    }
    const run = this.list.current;
    const pending = this.list.pending;
    // While a newer query is on its way the count of the old one would be a lie.
    if (!run || !run.started || (pending && run.request.query !== this.state.query)) {
      this.countEl.setText(t('counting'));
    } else {
      this.countEl.setText(this.countText(run));
    }
    const shown = pending ? null : run;
    for (const error of shown?.errors ?? []) {
      if (error.kind === 'regex') this.infoEl.createDiv({ cls: 'search-info-message mod-warning', text: t('errorRegex', { source: error.source }) });
    }
    if (shown?.degraded) this.infoEl.createDiv({ cls: 'search-info-message', text: t('degraded') });
  }

  private countText(run: SearchRun): string {
    const files = run.resultCount;
    if (files === 0) return run.busy || run.counting ? t('counting') : t('countNone');
    const matches = run.matchCount;
    let text: string;
    if (matches.complete && matches.count > 0) {
      if (files === 1) text = matches.count === 1 ? t('countOne') : t('countMatchesOneFile', { matches: matches.count });
      else text = t('countMatches', { matches: matches.count, count: files });
    } else {
      text = files === 1 ? t('countFile') : t('countFiles', { count: files });
    }
    return run.counting ? `${text}…` : text;
  }

  /** The empty field: what can be typed, and what was searched before. One tap each. */
  private renderOptions(): void {
    const optionsEl = this.infoEl.createDiv('search-suggest');
    optionsEl.createDiv({ cls: 'search-suggest-heading', text: t('optionsHeading') });
    for (const option of OPTIONS) {
      const itemEl = optionsEl.createDiv('search-suggest-item tappable');
      itemEl.createSpan({ cls: 'search-suggest-item-name', text: option.insert.replace(/[(#]$/, '') });
      itemEl.createSpan({ cls: 'search-suggest-item-desc', text: t(option.label) });
      buttonLike(itemEl, () => {
        this.inputEl.value = option.insert;
        this.state.query = option.insert;
        this.inputEl.focus();
        this.inputEl.setSelectionRange(option.insert.length, option.insert.length);
        this.renderInfo();
      });
    }
    const history = this.host.history();
    if (history.length === 0) return;
    const recentEl = this.infoEl.createDiv('search-suggest');
    const headingEl = recentEl.createDiv({ cls: 'search-suggest-heading', text: t('recentHeading') });
    const clearEl = headingEl.createDiv({ cls: 'clickable-icon search-suggest-clear', attr: { 'aria-label': t('clearRecent') } });
    setIcon(clearEl, 'lucide-x');
    buttonLike(clearEl, () => {
      this.host.clearHistory();
      this.renderInfo();
    });
    for (const query of history) {
      const itemEl = recentEl.createDiv('search-suggest-item tappable');
      itemEl.createSpan({ cls: 'search-suggest-item-name', text: query, attr: { dir: 'auto' } });
      buttonLike(itemEl, () => this.setQuery(query));
    }
  }

  private showResultMenu(evt: MouseEvent | KeyboardEvent, anchorEl: HTMLElement): void {
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle(t('copyResults'))
        .setIcon('lucide-copy')
        .onClick(() => void this.copyResults()),
    );
    if (evt instanceof MouseEvent && (evt.clientX !== 0 || evt.clientY !== 0)) {
      menu.showAtMouseEvent(evt);
    } else {
      const rect = anchorEl.getBoundingClientRect();
      menu.showAtPosition({ x: rect.left, y: rect.bottom });
    }
  }

  private async copyResults(): Promise<void> {
    const run = this.list.current;
    if (!run) return;
    const lines = run.entries
      .filter((entry) => entry.state === 'match' || (entry.state === 'pending' && entry.verdict === 'yes'))
      .map((entry) => `- ${this.app.fileManager.generateMarkdownLink(entry.file, '')}`);
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      new Notice(t('copied'));
    } catch {
      new Notice(t('copyFailed'));
    }
  }
}

/** The search view of the app, if it has one that is built. */
export function findSearchView(app: App): SearchView | null {
  for (const leaf of app.workspace.getLeavesOfType(SEARCH_VIEW_TYPE)) {
    if (leaf.view instanceof SearchView) return leaf.view;
  }
  return null;
}
