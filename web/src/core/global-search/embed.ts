// A `query` code block: the search results of its text, inside the note (design/compat/markdown.md).
import type { App } from 'obsidian';
import { MarkdownRenderChild, debounce, setIcon } from '@obsidian';
import { SearchRun, type TextStore } from './engine';
import { SearchResultList } from './results';
import { t } from './strings';

const REFRESH_DELAY = 800;

export class QueryBlock extends MarkdownRenderChild {
  private readonly app: App;
  private readonly store: TextStore;
  private readonly query: string;
  private readonly list: SearchResultList;
  private readonly refreshSoon = debounce(() => this.search(true), REFRESH_DELAY, true);

  constructor(app: App, store: TextStore, containerEl: HTMLElement, source: string, openInSearch: (query: string) => void) {
    super(containerEl);
    this.app = app;
    this.store = store;
    // A block is one query; line breaks are spaces.
    this.query = source.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join(' ');

    containerEl.addClass('internal-query');
    const headerEl = containerEl.createDiv('internal-query-header');
    setIcon(headerEl.createSpan('internal-query-header-icon'), 'lucide-search');
    headerEl.createSpan({ cls: 'internal-query-header-title', text: this.query === '' ? t('embedEmpty') : t('embedTitle', { query: this.query }), attr: { dir: 'auto' } });
    if (this.query !== '') {
      const openEl = headerEl.createEl('button', { cls: 'clickable-icon internal-query-header-link', attr: { type: 'button', 'aria-label': t('embedOpen') } });
      setIcon(openEl, 'lucide-arrow-up-right');
      openEl.addEventListener('click', (evt) => {
        evt.preventDefault();
        openInSearch(this.query);
      });
    }
    const resultsEl = containerEl.createDiv('search-result-container');
    this.list = new SearchResultList(app, resultsEl, { collapseAll: () => false, extraContext: () => false });
  }

  onload(): void {
    const { vault, metadataCache } = this.app;
    const changed = (): void => {
      this.refreshSoon();
    };
    this.registerEvent(vault.on('create', changed));
    this.registerEvent(vault.on('modify', changed));
    this.registerEvent(vault.on('delete', changed));
    this.registerEvent(vault.on('rename', changed));
    this.registerEvent(metadataCache.on('changed', changed));
    this.search(false);
  }

  onunload(): void {
    this.refreshSoon.cancel();
    this.list.destroy();
  }

  private search(keepScroll: boolean): void {
    if (this.query === '') return;
    // A block that scrolled out of the document was removed; it must not search on.
    if (keepScroll && !this.containerEl.isConnected) return;
    const list = this.list;
    const run: SearchRun = new SearchRun(this.app, this.store, { query: this.query, matchCase: false, sortOrder: 'alphabetical' }, () => {
      if (!run.cancelled) list.update();
    });
    list.show(run, keepScroll);
    void run.start().catch((error) => console.error(error));
  }
}
