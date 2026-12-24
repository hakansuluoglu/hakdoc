import type * as O from 'obsidian';
import { Platform } from '../obsidian/base/platform';
import { setIcon } from '../obsidian/icons/icons';
import type * as I from '../obsidian/internal';
import { collectSearchable } from '../obsidian/plugin/setting-renderer';
import { PluginSettingTab } from '../obsidian/plugin/setting-tab';
import { Modal } from '../obsidian/ui/modal';
import { t } from './strings';

type Section = 'options' | 'core-plugins' | 'community-plugins';

/** A settings tab as the modal handles it: the public class plus the members plugin-loader §6.3 lists. */
type Tab = O.SettingTab & {
  id: string;
  name: string;
  navEl: HTMLElement | null;
  renderTab?: () => void;
  plugin?: O.Plugin;
  /** Built-in tabs may list extra words the settings search should find them by. */
  searchTerms?: string[];
};

interface SearchEntry {
  tab: Tab;
  /** Setting name, or `null` for the tab itself. */
  name: string | null;
  text: string;
}

/** Builds the search box of dom-and-css §6. */
function createSearchInput(parent: HTMLElement, placeholder: string, onChange: (value: string) => void): HTMLInputElement {
  const container = parent.createDiv('search-input-container mod-raised');
  const input = container.createEl('input', { attr: { type: 'search', placeholder, 'aria-label': placeholder, enterkeyhint: 'search', spellcheck: 'false' } });
  const clear = container.createDiv({ cls: 'search-input-clear-button', attr: { 'aria-label': t('settings.search-clear'), role: 'button', tabindex: '0' } });
  const emit = (): void => onChange(input.value);
  input.addEventListener('input', emit);
  const reset = (): void => {
    input.value = '';
    emit();
    input.focus();
  };
  clear.addEventListener('click', reset);
  clear.addEventListener('keydown', (evt) => {
    if (evt.key === 'Enter' || evt.key === ' ') {
      evt.preventDefault();
      reset();
    }
  });
  return input;
}

/**
 * `app.setting`: the settings modal (plugin-loader §6.3, dom-and-css §7.4). It exists from start-up
 * and is reused; tabs register with `addSettingTab` and are rendered when opened.
 */
export class SettingModal extends Modal implements I.SettingModal {
  declare app: I.AppInternal;
  isOpen: boolean;
  activeTab: O.SettingTab | null;
  lastTabId: string;
  settingTabs: O.SettingTab[];
  pluginTabs: O.SettingTab[];
  tabContainer: HTMLElement;
  corePluginTabContainer: HTMLElement;
  communityPluginTabContainer: HTMLElement;
  tabHeadersEl: HTMLElement;
  tabContentContainer: HTMLElement;
  /** Title of the open tab, next to the back button. */
  tabTitleEl: HTMLElement;
  backButtonEl: HTMLElement;
  searchInputEl: HTMLInputElement;
  searchResultsEl: HTMLElement;
  /** Flattened tab names and declared setting names; rebuilt on demand after `refreshSearch`. */
  searchIndex: SearchEntry[] | null;
  /** Set while the open tab renders; guards against a tab whose `display()` calls `update()`. */
  rendering: boolean;

  constructor(app: I.AppInternal) {
    super(app);
    this.isOpen = false;
    this.activeTab = null;
    this.lastTabId = '';
    this.settingTabs = [];
    this.pluginTabs = [];
    this.searchIndex = null;
    this.rendering = false;

    this.modalEl.addClass('mod-settings', 'mod-sidebar-layout');
    this.titleEl.empty();
    this.backButtonEl = this.titleEl.createDiv({
      cls: 'clickable-icon modal-setting-back-button mod-raised',
      attr: { 'aria-label': t('settings.back'), role: 'button', tabindex: '0' },
    });
    setIcon(this.backButtonEl, 'lucide-chevron-left');
    this.backButtonEl.addEventListener('click', () => this.showTabList());
    this.backButtonEl.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter' || evt.key === ' ') {
        evt.preventDefault();
        this.showTabList();
      }
    });
    this.tabTitleEl = this.titleEl.createDiv({ text: t('settings.title') });

    this.contentEl.addClass('vertical-tabs-container');
    this.tabHeadersEl = this.contentEl.createDiv({ cls: 'vertical-tab-header', attr: { tabindex: '-1' } });
    const searchContainer = this.tabHeadersEl.createDiv('setting-search-container');
    this.searchInputEl = createSearchInput(searchContainer, t('settings.search'), (value) => this.onSearch(value));
    this.searchResultsEl = this.tabHeadersEl.createDiv('setting-search-results');
    this.searchResultsEl.hide();
    const groups = this.tabHeadersEl.createDiv('vertical-tab-header-group-container');
    this.tabContainer = this.createSection(groups, 'options', t('settings.section.options'));
    this.corePluginTabContainer = this.createSection(groups, 'core-plugins', t('settings.section.core-plugins'));
    this.communityPluginTabContainer = this.createSection(groups, 'community-plugins', t('settings.section.community-plugins'));
    this.tabContentContainer = this.contentEl.createDiv({ cls: 'vertical-tab-content-container', attr: { tabindex: '-1' } });
    this.tabHeadersEl.addEventListener('keydown', (evt) => this.onNavKey(evt));
    this.updateSectionVisibility();
  }

  private createSection(parent: HTMLElement, section: Section, title: string): HTMLElement {
    const group = parent.createDiv('vertical-tab-header-group');
    group.createDiv({ cls: 'vertical-tab-header-group-title', text: title });
    return group.createDiv({ cls: 'vertical-tab-header-group-items', attr: { 'data-section': section, role: 'tablist', 'aria-label': title, 'aria-orientation': 'vertical' } });
  }

  /** A section without tabs (no plugin has settings yet) shows no heading either. */
  private updateSectionVisibility(): void {
    for (const container of [this.tabContainer, this.corePluginTabContainer, this.communityPluginTabContainer]) {
      container.parentElement?.toggle(container.childElementCount > 0);
    }
  }

  private allTabs(): Tab[] {
    return [...this.settingTabs, ...this.pluginTabs] as Tab[];
  }

  private sectionOf(tab: Tab): Section {
    if (!(tab instanceof PluginSettingTab)) return 'options';
    // A core plugin's tab is a plugin tab too; it is told apart by the plugin it belongs to.
    const wrapper = this.app.internalPlugins?.getPluginById(tab.id);
    return wrapper && wrapper.instance === tab.plugin ? 'core-plugins' : 'community-plugins';
  }

  private containerOf(section: Section): HTMLElement {
    return section === 'options' ? this.tabContainer : section === 'core-plugins' ? this.corePluginTabContainer : this.communityPluginTabContainer;
  }

  // --- opening and closing ---------------------------------------------------------------------

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    super.open();
    this.searchInputEl.value = '';
    this.onSearch('');
    if (Platform.isPhone) {
      // A phone shows one thing at a time: first the list of tabs, then the chosen tab.
      this.showTabList();
      return;
    }
    const tabs = this.allTabs();
    const tab = tabs.find((candidate) => candidate.id === this.lastTabId) ?? (this.settingTabs[0] as Tab | undefined) ?? tabs[0];
    if (tab) this.openTab(tab);
  }

  close(): void {
    if (!this.isOpen) return;
    this.hideActiveTab(true);
    this.isOpen = false;
    super.close();
  }

  /** "Back" (browser button, back swipe): on a phone a step from the open tab to the list, otherwise out of the settings. */
  onHistoryBack(): void {
    if (Platform.isPhone && this.modalEl.hasClass('is-tab-open')) this.showTabList();
    else this.close();
  }

  /** Hides the active tab; `lastTabId` stays so the next `open()` returns to it. */
  private hideActiveTab(guarded: boolean): void {
    const tab = this.activeTab as Tab | null;
    if (!tab) return;
    this.activeTab = null;
    // The tab empties its container: a field in it that holds the focus must hear `blur` first
    // (Safari and Firefox send none to an element that is removed), or its suggestion list stays.
    // Only a field of this tab: the sidebar entry or the search box that asked for the switch keeps
    // the focus, or the arrow keys would stop working after the first tab.
    const focused = this.containerEl.ownerDocument.activeElement;
    if (focused instanceof HTMLElement && tab.containerEl.contains(focused)) focused.blur();
    tab.navEl?.removeClass('is-active');
    tab.navEl?.setAttr('aria-selected', 'false');
    if (guarded) {
      try {
        tab.hide();
      } catch (error) {
        console.error(error);
      }
    } else {
      tab.hide();
    }
    tab.containerEl.detach();
  }

  /** Phone layout: back from a tab to the list of tabs. */
  showTabList(): void {
    this.hideActiveTab(true);
    this.modalEl.removeClass('is-tab-open');
    this.tabTitleEl.setText(t('settings.title'));
    this.updateRovingFocus();
  }

  openTabById(id: string): O.SettingTab | null {
    const tab = (this.settingTabs as Tab[]).find((candidate) => candidate.id === id) ?? (this.pluginTabs as Tab[]).find((candidate) => candidate.id === id);
    if (!tab) return null;
    this.openTab(tab);
    return tab;
  }

  openTab(tab: O.SettingTab): void {
    const next = tab as Tab;
    if (this.activeTab && this.activeTab !== next) this.hideActiveTab(true);
    this.activeTab = next;
    this.lastTabId = next.id;
    next.navEl?.addClass('is-active');
    next.navEl?.setAttr('aria-selected', 'true');
    this.modalEl.addClass('is-tab-open');
    this.tabTitleEl.setText(next.name ?? '');
    this.tabContentContainer.appendChild(next.containerEl);
    this.updateRovingFocus();
    this.renderActiveTab();
  }

  private renderActiveTab(): void {
    const tab = this.activeTab as Tab | null;
    // A tab whose `display()` calls `update()` asks for a re-render of itself; once is enough.
    if (!tab || this.rendering) return;
    this.rendering = true;
    try {
      // A classic plugin tab has no definitions, so this ends in its own `display()`.
      if (typeof tab.renderTab === 'function') tab.renderTab();
      else tab.display();
    } catch (error) {
      // A plugin's broken tab must not take the whole settings screen with it.
      console.error(error);
      tab.containerEl.createDiv({ cls: 'setting-tab-error mod-warning', text: t('settings.tab-error', { reason: error instanceof Error ? error.message : String(error) }) });
    } finally {
      this.rendering = false;
    }
  }

  // --- registration ----------------------------------------------------------------------------

  addSettingTab(tab: O.SettingTab): void {
    const added = tab as Tab;
    if (!added.navEl) added.navEl = this.createNavEl(added);
    added.update();
    const section = this.sectionOf(added);
    if (section === 'options') this.settingTabs.push(added);
    else this.pluginTabs.push(added);
    this.placeNavEl(added, section);
    this.searchIndex = null;
    this.updateSectionVisibility();
    this.updateRovingFocus();
  }

  removeSettingTab(tab: O.SettingTab): void {
    const removed = tab as Tab;
    const wasActive = this.activeTab === removed;
    if (wasActive) this.hideActiveTab(true);
    this.settingTabs = this.settingTabs.filter((other) => other !== removed);
    this.pluginTabs = this.pluginTabs.filter((other) => other !== removed);
    removed.navEl?.detach();
    removed.containerEl.detach();
    this.searchIndex = null;
    this.updateSectionVisibility();
    if (wasActive && this.isOpen) {
      if (Platform.isPhone) this.showTabList();
      else if (this.settingTabs[0]) this.openTab(this.settingTabs[0]);
    }
    this.updateRovingFocus();
  }

  private createNavEl(tab: Tab): HTMLElement {
    const navEl = createDiv({
      cls: 'vertical-tab-nav-item tappable',
      attr: { 'data-setting-id': tab.id ?? '', tabindex: '-1', role: 'tab', 'aria-selected': 'false' },
    });
    if (tab.icon) setIcon(navEl.createDiv('vertical-tab-nav-item-icon'), tab.icon);
    navEl.createDiv({ cls: 'vertical-tab-nav-item-title', text: tab.name ?? '' });
    setIcon(navEl.createDiv('vertical-tab-nav-item-chevron'), 'lucide-chevron-right');
    navEl.addEventListener('click', () => this.openTab(tab));
    return navEl;
  }

  /** Built-in tabs keep insertion order; the two plugin sections are sorted by name. */
  private placeNavEl(tab: Tab, section: Section): void {
    const container = this.containerOf(section);
    if (!tab.navEl) return;
    if (section === 'options') {
      container.appendChild(tab.navEl);
      return;
    }
    const siblings = (this.pluginTabs as Tab[]).filter((other) => other !== tab && other.navEl?.parentElement === container);
    const name = String(tab.name ?? '');
    const before = siblings
      .filter((other) => String(other.name ?? '').localeCompare(name) > 0)
      .sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')))[0];
    container.insertBefore(tab.navEl, before?.navEl ?? null);
  }

  // --- keyboard --------------------------------------------------------------------------------

  private visibleNavEls(): HTMLElement[] {
    // While a search is shown the sidebar lists its results, otherwise the tabs.
    const searching = this.searchResultsEl.childElementCount > 0;
    const scope = searching ? this.searchResultsEl : (this.tabHeadersEl.querySelector<HTMLElement>('.vertical-tab-header-group-container') ?? this.tabHeadersEl);
    return Array.from(scope.querySelectorAll<HTMLElement>('.vertical-tab-nav-item'));
  }

  /** Exactly one sidebar entry is in the tab order (the active one, or the first); arrows move between them. */
  private updateRovingFocus(): void {
    const items = Array.from(this.tabHeadersEl.querySelectorAll<HTMLElement>('.vertical-tab-nav-item'));
    const current = (this.activeTab as Tab | null)?.navEl ?? items[0];
    for (const item of items) item.setAttr('tabindex', item === current ? '0' : '-1');
  }

  private onNavKey(evt: KeyboardEvent): void {
    const target = evt.target as HTMLElement | null;
    const item = target?.closest<HTMLElement>('.vertical-tab-nav-item');
    if (!item) return;
    if (evt.key === 'Enter' || evt.key === ' ') {
      evt.preventDefault();
      item.click();
      return;
    }
    if (evt.key !== 'ArrowDown' && evt.key !== 'ArrowUp' && evt.key !== 'Home' && evt.key !== 'End') return;
    const items = this.visibleNavEls();
    const index = items.indexOf(item);
    if (index === -1) return;
    evt.preventDefault();
    const next =
      evt.key === 'Home' ? items[0] : evt.key === 'End' ? items[items.length - 1] : items[(index + (evt.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
    next?.focus();
  }

  // --- search ----------------------------------------------------------------------------------

  refreshSearch(): void {
    this.searchIndex = null;
  }

  refreshCurrentPage(tab: O.SettingTab): void {
    if (this.isOpen && this.activeTab === tab) this.renderActiveTab();
  }

  private buildSearchIndex(): SearchEntry[] {
    const entries: SearchEntry[] = [];
    for (const tab of this.allTabs()) {
      entries.push({ tab, name: null, text: [tab.name, ...(tab.searchTerms ?? [])].join(' ').toLowerCase() });
      for (const item of collectSearchable(tab.settingItems ?? [])) {
        entries.push({ tab, name: item.name, text: item.text.toLowerCase() });
      }
    }
    return entries;
  }

  private onSearch(value: string): void {
    const query = value.trim().toLowerCase();
    this.searchResultsEl.empty();
    const groupsEl = this.tabHeadersEl.querySelector<HTMLElement>('.vertical-tab-header-group-container');
    if (query === '') {
      this.searchResultsEl.hide();
      groupsEl?.show();
      return;
    }
    this.searchIndex ??= this.buildSearchIndex();
    const words = query.split(/\s+/);
    const matches = this.searchIndex.filter((entry) => words.every((word) => entry.text.includes(word))).slice(0, 50);
    groupsEl?.hide();
    this.searchResultsEl.show();
    if (matches.length === 0) {
      this.searchResultsEl.createDiv({ cls: 'setting-search-empty', text: t('settings.search-empty') });
      return;
    }
    for (const match of matches) {
      const row = this.searchResultsEl.createDiv({ cls: 'vertical-tab-nav-item tappable', attr: { tabindex: '0', role: 'button' } });
      row.createDiv({ cls: 'vertical-tab-nav-item-title', text: match.name ? `${match.tab.name} › ${match.name}` : match.tab.name });
      row.addEventListener('click', () => this.revealSearchResult(match));
    }
  }

  private revealSearchResult(match: SearchEntry): void {
    this.openTab(match.tab);
    if (!match.name) return;
    const names = Array.from(match.tab.containerEl.querySelectorAll<HTMLElement>('.setting-item-name'));
    const row = names.find((el) => el.textContent === match.name)?.closest<HTMLElement>('.setting-item');
    if (!row) return;
    row.scrollIntoView?.({ block: 'center' });
    row.addClass('is-flashing');
    window.setTimeout(() => row.removeClass('is-flashing'), 1500);
  }
}
