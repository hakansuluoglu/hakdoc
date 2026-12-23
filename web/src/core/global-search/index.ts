import type { App, PluginManifest, View } from 'obsidian';
import { Plugin } from '@obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';
import { QueryBlock } from './embed';
import { TextStore } from './engine';
import { t } from './strings';
import { SEARCH_VIEW_TYPE, SearchView, findSearchView } from './view';

const HISTORY_KEY = 'search-history';
const HISTORY_MAX = 10;

export class GlobalSearchPlugin extends Plugin {
  /** Texts read for one search serve the next: the view and every `query` block share them. */
  private store!: TextStore;

  async onload(): Promise<void> {
    this.store = new TextStore(this.app);
    this.registerView(
      SEARCH_VIEW_TYPE,
      (leaf) =>
        new SearchView(leaf, {
          store: this.store,
          history: () => this.history(),
          remember: (query) => this.remember(query),
          clearHistory: () => this.app.saveLocalStorage(HISTORY_KEY, null),
        }) as unknown as View,
    );
    this.addCommand({
      id: 'open',
      name: t('commandOpen'),
      icon: 'lucide-search',
      hotkeys: [{ modifiers: ['Mod', 'Shift'], key: 'f' }],
      callback: () => this.openFromCommand(),
    });
    this.addRibbonIcon('lucide-search', t('name'), () => this.reveal(null, true));
    this.registerMarkdownCodeBlockProcessor('query', (source, el, ctx) => {
      ctx.addChild(new QueryBlock(this.app, this.store, el, source, (query) => this.openGlobalSearch(query)));
    });
    // Find in the note that is open: the hotkey has no touch equivalent, so the note's menu offers it.
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, _file, source, leaf) => {
        const view = leaf?.view as { showSearch?: (replace?: boolean) => void } | undefined;
        if (source !== 'more-options' || typeof view?.showSearch !== 'function') return;
        menu.addItem((item) =>
          item
            .setSection('action')
            .setTitle(t('findInNote'))
            .setIcon('lucide-search')
            .onClick(() => view.showSearch?.(false)),
        );
      }),
    );
    this.registerObsidianProtocolHandler('search', (params) => {
      this.openGlobalSearch(typeof params.query === 'string' ? params.query : '');
    });
  }

  /**
   * Shows the search view with `query` (the `tag:` links of rendered notes and Kanban call this;
   * plugin-loader §6.4).
   */
  openGlobalSearch(query: string): void {
    // No keyboard over the results on a touch screen: whoever tapped a tag wants to read them.
    this.reveal(String(query ?? ''), matchMedia('(pointer: fine)').matches);
  }

  getGlobalSearchQuery(): string {
    return findSearchView(this.app)?.getQuery() ?? '';
  }

  private openFromCommand(): void {
    // Selected text is what the user wants to look for.
    let selection = '';
    try {
      selection = this.app.workspace.activeEditor?.editor?.getSelection() ?? '';
    } catch {
      selection = '';
    }
    // The reading view has no editor selection, only the page's.
    if (selection === '') selection = activeDocument.getSelection()?.toString() ?? '';
    selection = selection.trim();
    this.reveal(selection !== '' && !selection.includes('\n') ? selection : null, true);
  }

  private reveal(query: string | null, focus: boolean): void {
    const apply = (view: unknown): void => {
      if (!(view instanceof SearchView)) return;
      if (query !== null && view.getQuery() !== query) view.setQuery(query);
      if (focus) view.focusInput();
    };
    const revealed = this.app.workspace.ensureSideLeaf(SEARCH_VIEW_TYPE, 'left', { active: true, reveal: true });
    // A view that exists is on screen by now (the drawer opens before the first wait). Focusing
    // here, still inside the tap that asked, is what lets a phone raise its keyboard.
    apply(findSearchView(this.app));
    void revealed.then((leaf) => apply(leaf.view), (error: unknown) => console.error(error));
  }

  private history(): string[] {
    const stored: unknown = this.app.loadLocalStorage(HISTORY_KEY);
    return Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === 'string') : [];
  }

  private remember(query: string): void {
    const text = query.trim();
    if (text === '') return;
    const next = [text, ...this.history().filter((other) => other !== text)].slice(0, HISTORY_MAX);
    this.app.saveLocalStorage(HISTORY_KEY, next);
  }
}

const definition: InternalPluginDefinition = {
  id: 'global-search',
  name: t('name'),
  description: t('description'),
  defaultOn: true,
  create: (app: App, manifest: PluginManifest) => new GlobalSearchPlugin(app, manifest),
};

export default definition;
