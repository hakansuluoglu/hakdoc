// Words and characters of the note, or of the selection, in the status bar. Where the status bar
// is not displayed (touch devices) the same line is the last item of the note's more-options menu.
import { MarkdownView, Plugin, debounce } from '@obsidian';
import { asInternal, type InternalPluginDefinition } from '@obsidian/internal';
import { countText, withoutFrontmatter, type TextCount } from './count';
import { STRINGS } from './strings';

interface Counted extends TextCount {
  selection: boolean;
}

class WordCountPlugin extends Plugin {
  private itemEl: HTMLElement | null = null;
  private wordsEl: HTMLElement | null = null;
  private charactersEl: HTMLElement | null = null;
  private requestUpdate = debounce(() => this.update(), 150, true);

  async onload(): Promise<void> {
    const itemEl = this.addStatusBarItem();
    this.itemEl = itemEl;
    this.wordsEl = itemEl.createSpan({ cls: 'status-bar-item-segment' });
    this.charactersEl = itemEl.createSpan({ cls: 'status-bar-item-segment' });
    itemEl.hide();

    const { workspace } = asInternal(this.app);
    const refresh = (): void => void this.requestUpdate();
    this.registerEvent(workspace.on('quick-preview', refresh));
    this.registerEvent(workspace.on('editor-selection-change', refresh));
    this.registerEvent(workspace.on('file-open', refresh));
    this.registerEvent(workspace.on('active-leaf-change', refresh));
    this.registerEvent(workspace.on('layout-change', refresh));
    // A selection in the reading view has no editor event of its own.
    this.registerDomEvent(document, 'selectionchange', () => {
      if (this.activeView()?.getMode() === 'preview') this.requestUpdate();
    });
    this.registerEvent(
      workspace.on('file-menu', (menu, _file, source, leaf) => {
        if (source !== 'more-options' || this.statusBarShown()) return;
        const view = leaf?.view;
        const counted = view instanceof MarkdownView ? this.count(view) : null;
        if (!counted) return;
        const words = STRINGS.words(counted.words);
        const characters = STRINGS.characters(counted.characters);
        // No section: items without one are shown last, below what the note and its pane offer.
        menu.addItem((item) =>
          item
            .setIcon('lucide-whole-word')
            .setTitle(counted.selection ? STRINGS.menuSelection(words, characters) : STRINGS.menu(words, characters))
            .setDisabled(true),
        );
      }),
    );
    this.register(() => this.requestUpdate.cancel());
    workspace.onLayoutReady(() => this.update());
  }

  private activeView(): MarkdownView | null {
    const { workspace } = this.app;
    const file = workspace.getActiveFile();
    // The main area's tab, also while a side pane has the focus.
    const view = typeof workspace.getMostRecentLeaf === 'function' ? workspace.getMostRecentLeaf(workspace.rootSplit)?.view : null;
    return view instanceof MarkdownView && view.file !== null && view.file === file ? view : null;
  }

  private statusBarShown(): boolean {
    const bar = this.itemEl?.parentElement;
    return !!bar && getComputedStyle(bar).display !== 'none';
  }

  /** The selection when there is one, else the whole body of the note. */
  private count(view: MarkdownView): Counted {
    let selected = '';
    if (view.getMode() === 'source') {
      selected = view.editor.getSelection();
    } else {
      const selection = view.containerEl.ownerDocument.getSelection();
      if (selection && !selection.isCollapsed && selection.anchorNode && view.contentEl.contains(selection.anchorNode)) selected = selection.toString();
    }
    if (selected.trim() !== '') return { ...countText(selected), selection: true };
    return { ...countText(withoutFrontmatter(view.getViewData())), selection: false };
  }

  private update(): void {
    const { itemEl, wordsEl, charactersEl } = this;
    if (!itemEl || !wordsEl || !charactersEl) return;
    const view = this.activeView();
    if (!view) {
      itemEl.hide();
      return;
    }
    const counted = this.count(view);
    const words = STRINGS.words(counted.words);
    const characters = STRINGS.characters(counted.characters);
    // Unchanged text is not written again: assistive tech would announce it on every keystroke.
    if (wordsEl.textContent !== words) wordsEl.setText(words);
    if (charactersEl.textContent !== characters) charactersEl.setText(characters);
    itemEl.toggleClass('mod-selection', counted.selection);
    itemEl.setAttribute('aria-label', counted.selection ? STRINGS.labelSelection(words, characters) : STRINGS.labelNote(words, characters));
    itemEl.setAttribute('data-tooltip-position', 'top');
    itemEl.show();
  }
}

const definition: InternalPluginDefinition = {
  id: 'word-count',
  name: STRINGS.name,
  description: STRINGS.description,
  defaultOn: true,
  create: (app, manifest) => new WordCountPlugin(app, manifest),
};
export default definition;
