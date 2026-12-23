import { Component } from '../../obsidian/base/component';
import { Platform } from '../../obsidian/base/platform';
import { setIcon } from '../../obsidian/icons/icons';
import type * as I from '../../obsidian/internal';
import { MarkdownRenderer } from '../../obsidian/markdown/renderer';
import { fetchReadme } from '../../obsidian/plugin/registry';
import { Modal } from '../../obsidian/ui/modal';
import { t } from '../strings';

const PAGE_SIZE = 60;

export interface SortOption<T> {
  id: string;
  label: string;
  compare(a: T, b: T): number;
}

/**
 * The two-pane registry browser shared by community plugins and community themes: a searchable,
 * sortable list on one side, the chosen entry with its actions and README on the other. On a phone
 * the two panes take turns. Nothing is downloaded or changed until the user presses a button in the
 * details pane.
 */
export abstract class BrowserModal<T> extends Modal {
  declare app: I.AppInternal;
  items: T[];
  selected: T | null;
  query: string;
  sortId: string;
  installedOnly: boolean;
  shownCount: number;
  /** Counts list renders, so a slow details request cannot overwrite a newer selection. */
  detailsToken: number;
  /** Owns whatever the rendered README registered; replaced with each details render. */
  readmeComponent: Component | null;
  searchEl!: HTMLInputElement;
  listEl!: HTMLElement;
  countEl!: HTMLElement;
  detailsEl!: HTMLElement;
  /** Key of an entry to open as soon as the list is there (`show-plugin`, `show-theme`). */
  initialKey: string | null;

  constructor(app: I.AppInternal, initialKey: string | null = null) {
    super(app);
    this.items = [];
    this.selected = null;
    this.query = '';
    this.sortId = this.sortOptions()[0]?.id ?? '';
    this.installedOnly = false;
    this.shownCount = PAGE_SIZE;
    this.detailsToken = 0;
    this.readmeComponent = null;
    this.initialKey = initialKey;
  }

  // --- what a concrete browser provides ---------------------------------------------------------

  abstract title(): string;
  abstract searchPlaceholder(): string;
  abstract load(): Promise<T[]>;
  abstract key(item: T): string;
  abstract searchText(item: T): string;
  abstract isInstalled(item: T): boolean;
  abstract sortOptions(): SortOption<T>[];
  abstract repo(item: T): string;
  abstract renderCard(el: HTMLElement, item: T): void;
  /** Fills the details pane above the README; may be async (it usually needs the entry's manifest). */
  abstract renderInfo(el: HTMLElement, item: T, rerender: () => void): Promise<void> | void;

  // --- modal --------------------------------------------------------------------------------------

  onOpen(): void {
    const { modalEl, contentEl } = this;
    modalEl.addClass('mod-community-modal', 'mod-sidebar-layout');
    this.titleEl.empty();
    const back = this.titleEl.createDiv({
      cls: 'clickable-icon community-modal-back-button mod-raised',
      attr: { 'aria-label': t('browser.back'), role: 'button', tabindex: '0' },
    });
    setIcon(back, 'lucide-chevron-left');
    const leave = (): void => this.showList();
    back.addEventListener('click', leave);
    back.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter' || evt.key === ' ') {
        evt.preventDefault();
        leave();
      }
    });
    this.titleEl.createDiv({ text: this.title() });

    contentEl.empty();
    const sidebar = contentEl.createDiv('community-modal-sidebar');
    const controls = sidebar.createDiv('community-modal-controls');
    const searchContainer = controls.createDiv('search-input-container');
    this.searchEl = searchContainer.createEl('input', {
      attr: { type: 'search', placeholder: this.searchPlaceholder(), 'aria-label': this.searchPlaceholder(), enterkeyhint: 'search', spellcheck: 'false' },
    });
    this.searchEl.addEventListener('input', () => {
      this.query = this.searchEl.value;
      this.shownCount = PAGE_SIZE;
      this.renderList();
    });
    const options = controls.createDiv('community-modal-filters');
    const sortLabel = options.createEl('label', { cls: 'community-modal-sort', text: `${t('browser.sort')} ` });
    const sortEl = sortLabel.createEl('select', { cls: 'dropdown' });
    for (const option of this.sortOptions()) sortEl.createEl('option', { text: option.label, attr: { value: option.id } });
    sortEl.value = this.sortId;
    sortEl.addEventListener('change', () => {
      this.sortId = sortEl.value;
      this.renderList();
    });
    const installedLabel = options.createEl('label', { cls: 'community-modal-installed-only' });
    const installedEl = installedLabel.createEl('input', { attr: { type: 'checkbox' } });
    installedLabel.appendText(` ${t('browser.installed-only')}`);
    installedEl.addEventListener('change', () => {
      this.installedOnly = installedEl.checked;
      this.shownCount = PAGE_SIZE;
      this.renderList();
    });
    this.countEl = controls.createDiv({ cls: 'community-modal-search-summary', attr: { 'aria-live': 'polite' } });
    this.listEl = sidebar.createDiv({ cls: 'community-modal-search-results', attr: { role: 'listbox', 'aria-label': this.title() } });
    this.detailsEl = contentEl.createDiv('community-modal-details');
    void this.reload();
  }

  onClose(): void {
    this.detailsToken++;
    this.readmeComponent?.unload();
    this.readmeComponent = null;
    this.contentEl.empty();
  }

  async reload(): Promise<void> {
    this.listEl.empty();
    this.listEl.createDiv({ cls: 'community-modal-status', text: t('browser.loading') });
    try {
      this.items = await this.load();
    } catch (error) {
      this.listEl.empty();
      const status = this.listEl.createDiv({ cls: 'community-modal-status mod-warning' });
      status.createDiv({ text: t('browser.failed', { reason: error instanceof Error ? error.message : String(error) }) });
      status.createEl('button', { text: t('browser.retry'), attr: { type: 'button' } }).addEventListener('click', () => void this.reload());
      return;
    }
    this.renderList();
    if (this.initialKey !== null) {
      const wanted = this.initialKey.toLowerCase();
      this.initialKey = null;
      const item = this.items.find((candidate) => this.key(candidate).toLowerCase() === wanted);
      if (item) this.select(item);
    }
  }

  private filtered(): T[] {
    const words = this.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const sort = this.sortOptions().find((option) => option.id === this.sortId);
    const matches = this.items.filter((item) => {
      if (this.installedOnly && !this.isInstalled(item)) return false;
      const text = this.searchText(item).toLowerCase();
      return words.every((word) => text.includes(word));
    });
    return sort ? matches.sort((a, b) => sort.compare(a, b)) : matches;
  }

  renderList(): void {
    const matches = this.filtered();
    this.listEl.empty();
    const shown = matches.slice(0, this.shownCount);
    this.countEl.setText(t('browser.count', { shown: shown.length, total: matches.length }));
    if (matches.length === 0) {
      this.listEl.createDiv({ cls: 'community-modal-status', text: t('browser.empty') });
      return;
    }
    for (const item of shown) {
      const card = this.listEl.createDiv({
        cls: 'community-item tappable',
        attr: { role: 'option', tabindex: '0', 'data-key': this.key(item), 'aria-selected': String(item === this.selected) },
      });
      card.toggleClass('is-selected', item === this.selected);
      this.renderCard(card, item);
      if (this.isInstalled(item)) card.createDiv({ cls: 'community-item-badge flair', text: t('browser.installed') });
      const open = (): void => this.select(item);
      card.addEventListener('click', open);
      card.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter' || evt.key === ' ') {
          evt.preventDefault();
          open();
        } else if (evt.key === 'ArrowDown' || evt.key === 'ArrowUp') {
          evt.preventDefault();
          const next = (evt.key === 'ArrowDown' ? card.nextElementSibling : card.previousElementSibling) as HTMLElement | null;
          next?.focus();
        }
      });
    }
    if (matches.length > shown.length) {
      const more = this.listEl.createEl('button', { cls: 'community-modal-more', text: t('browser.more'), attr: { type: 'button' } });
      more.addEventListener('click', () => {
        this.shownCount += PAGE_SIZE;
        this.renderList();
      });
    }
  }

  /** Phone layout: back from the details to the list. */
  showList(): void {
    this.modalEl.removeClass('is-details-open');
    if (Platform.isPhone) this.selected = null;
  }

  select(item: T): void {
    this.selected = item;
    for (const card of Array.from(this.listEl.querySelectorAll<HTMLElement>('.community-item'))) {
      const active = card.dataset.key === this.key(item);
      card.toggleClass('is-selected', active);
      card.setAttr('aria-selected', String(active));
    }
    this.modalEl.addClass('is-details-open');
    void this.renderDetails();
  }

  async renderDetails(): Promise<void> {
    const item = this.selected;
    const token = ++this.detailsToken;
    this.readmeComponent?.unload();
    this.readmeComponent = null;
    this.detailsEl.empty();
    if (!item) return;
    const infoEl = this.detailsEl.createDiv('community-modal-info');
    const readmeEl = this.detailsEl.createDiv('community-modal-readme markdown-rendered');
    readmeEl.setText(t('browser.readme-loading'));
    const rerender = (): void => {
      if (this.selected === item) {
        this.renderList();
        void this.renderDetails();
      }
    };
    try {
      await this.renderInfo(infoEl, item, rerender);
    } catch (error) {
      console.error(error);
      infoEl.createDiv({ cls: 'mod-warning', text: t('browser.failed', { reason: error instanceof Error ? error.message : String(error) }) });
    }
    if (token !== this.detailsToken) return;
    let readme: string;
    try {
      readme = await fetchReadme(this.repo(item));
    } catch {
      if (token === this.detailsToken) readmeEl.setText(t('browser.readme-failed'));
      return;
    }
    if (token !== this.detailsToken) return;
    readmeEl.empty();
    const component = new Component();
    component.load();
    this.readmeComponent = component;
    try {
      // Rendered like any note, sanitised by the renderer; an empty source path keeps relative
      // links from resolving into the vault.
      await MarkdownRenderer.render(this.app, readme, readmeEl, '', component);
    } catch (error) {
      console.error(error);
      readmeEl.setText(readme);
    }
  }
}

/** Adds a labelled action button to a details pane. */
export function actionButton(parent: HTMLElement, label: string, onClick: (button: HTMLButtonElement) => void | Promise<void>, cls?: string): HTMLButtonElement {
  const button = parent.createEl('button', { text: label, cls, attr: { type: 'button' } });
  button.addEventListener('click', () => void onClick(button));
  return button;
}
