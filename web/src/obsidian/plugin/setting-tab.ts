import type * as O from 'obsidian';
import type * as I from '../internal';
import { asInternal } from '../internal';
import { setIcon } from '../icons/icons';
import { renderDefinitions, type RenderedItem } from './setting-renderer';
import { t } from './strings';

interface PluginWithSettings extends O.Plugin {
  settings?: Record<string, unknown>;
}

/**
 * Base class of every settings tab (plugin-loader §6.3). `app.setting.addSettingTab` calls
 * `update()`, opening the tab calls `renderTab()`: the declarative renderer when the tab declares
 * definitions, the tab's own `display()` otherwise.
 */
export abstract class SettingTab implements O.SettingTab {
  icon!: O.IconName;
  app: O.App;
  containerEl: HTMLElement;
  settingItems: O.SettingDefinitionItem[];
  /** `app.setting`. */
  setting: I.SettingModal;
  /** The sidebar entry; created by `app.setting.addSettingTab`. */
  navEl: HTMLElement | null;
  /** Manifest id for a plugin tab, one of the built-in tab ids otherwise. */
  id!: string;
  /** Sidebar title. */
  name!: string;
  /** What the declarative renderer produced on the last render. */
  renderedItems: RenderedItem[];

  // The typings declare no constructor arguments here; `PluginSettingTab` and the built-in tabs pass the app.
  constructor(app?: O.App) {
    this.app = app as O.App;
    this.setting = (app ? asInternal(app).setting : undefined) as I.SettingModal;
    this.containerEl = createDiv('vertical-tab-content');
    this.navEl = null;
    this.settingItems = [];
    this.renderedItems = [];
  }

  getSettingDefinitions(): O.SettingDefinitionItem[] {
    return [];
  }

  update(): void {
    this.settingItems = this.getSettingDefinitions();
    // `setting` is looked up again: a tab constructed before the modal existed has none yet.
    const setting = this.setting ?? (this.app ? asInternal(this.app).setting : undefined);
    setting?.refreshSearch();
    setting?.refreshCurrentPage(this);
  }

  getControlValue(key: string): unknown {
    return asInternal(this.app).vault.getConfig(key);
  }

  setControlValue(key: string, value: unknown): void | Promise<void> {
    asInternal(this.app).vault.setConfig(key, value);
  }

  getControlBinding(key: string): { value: unknown; onChange: (value: unknown) => unknown } {
    return { value: this.getControlValue(key), onChange: (value: unknown) => this.setControlValue(key, value) };
  }

  refreshDomState(): void {
    for (const item of this.renderedItems) item.refresh();
  }

  /** Called by the modal when the tab is shown. */
  renderTab(): void {
    if (this.settingItems.length > 0) renderDeclaredTab(this);
    else this.display();
  }

  display(): void {
    renderDeclaredTab(this);
  }

  hide(): void {}

  getElementForDefinition(definition: unknown): HTMLElement | null {
    return this.renderedItems.find((item) => item.definition === definition)?.el ?? null;
  }

  getDefinitionForElement(el: HTMLElement): unknown {
    return this.renderedItems.find((item) => item.el === el || item.el.contains(el))?.definition ?? null;
  }
}

function teardown(tab: SettingTab): void {
  for (const item of tab.renderedItems) {
    try {
      item.cleanup?.();
    } catch (error) {
      console.error(error);
    }
  }
  tab.renderedItems = [];
}

/** Replaces the tab's content with its declared definitions; a page entry swaps the content for that page. */
function renderDeclaredTab(tab: SettingTab): void {
  teardown(tab);
  tab.containerEl.empty();
  const openPage = (page: O.SettingDefinitionPage): void => showPage(tab, page, () => renderDeclaredTab(tab));
  tab.renderedItems = renderDefinitions(tab, tab.containerEl, tab.settingItems, openPage);
}

function showPage(tab: SettingTab, definition: O.SettingDefinitionPage, back: () => void): void {
  teardown(tab);
  tab.containerEl.empty();
  let page: O.SettingPage | null = null;
  const leave = (): void => {
    try {
      page?.hide();
    } catch (error) {
      console.error(error);
    }
    back();
  };
  if (definition.page) {
    page = definition.page();
    page.title = page.title || definition.name;
    fillTitlebar(page.titlebarEl, page.title, leave);
    tab.containerEl.appendChild(page.rootEl);
    page.display();
    return;
  }
  const rootEl = tab.containerEl.createDiv('setting-page');
  fillTitlebar(rootEl.createDiv('setting-page-titlebar'), definition.name, leave);
  const contentEl = rootEl.createDiv('setting-page-content');
  const openNested = (nested: O.SettingDefinitionPage): void => showPage(tab, nested, () => showPage(tab, definition, back));
  tab.renderedItems = renderDefinitions(tab, contentEl, definition.items ?? [], openNested);
}

function fillTitlebar(titlebarEl: HTMLElement, title: string, back: () => void): void {
  titlebarEl.empty();
  const backEl = titlebarEl.createEl('button', { cls: 'clickable-icon setting-page-back-button', attr: { 'aria-label': t('settings.back'), type: 'button' } });
  setIcon(backEl, 'lucide-arrow-left');
  backEl.addEventListener('click', back);
  titlebarEl.createDiv({ cls: 'setting-page-title', text: title });
}

export abstract class PluginSettingTab extends SettingTab implements O.PluginSettingTab {
  plugin: O.Plugin;

  constructor(app: O.App, plugin: O.Plugin) {
    super(app);
    this.plugin = plugin;
    this.name = plugin?.manifest?.name;
    this.id = plugin?.manifest?.id;
  }

  getSettingDefinitions(): O.SettingDefinitionItem[] {
    return [];
  }

  getControlValue(key: string): unknown {
    return (this.plugin as PluginWithSettings).settings?.[key];
  }

  setControlValue(key: string, value: unknown): void | Promise<void> {
    const plugin = this.plugin as PluginWithSettings;
    plugin.settings ??= {};
    plugin.settings[key] = value;
    return plugin.saveData(plugin.settings);
  }
}

/** A sub-page of a settings tab that renders itself (typings since 1.13). */
export abstract class SettingPage implements O.SettingPage {
  rootEl: HTMLElement;
  titlebarEl: HTMLElement;
  containerEl: HTMLElement;
  title: string;

  constructor() {
    this.rootEl = createDiv('setting-page');
    this.titlebarEl = this.rootEl.createDiv('setting-page-titlebar');
    this.containerEl = this.rootEl.createDiv('setting-page-content');
    this.title = '';
  }

  abstract display(): void;

  hide(): void {}
}
