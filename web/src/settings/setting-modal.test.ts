import type * as O from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../obsidian/ui/modal', () => import('../obsidian/plugin/testing/fake-ui'));
vi.mock('../obsidian/ui/setting', () => import('../obsidian/plugin/testing/fake-ui'));
vi.mock('../obsidian/ui/notice', () => import('../obsidian/plugin/testing/fake-ui'));
vi.mock('../obsidian/markdown/renderer', () => import('../obsidian/plugin/testing/fake-ui'));

import { Platform } from '../obsidian/base/platform';
import { Plugin } from '../obsidian/plugin/plugin';
import { PluginSettingTab, SettingPage, SettingTab } from '../obsidian/plugin/setting-tab';
import { createTestApp, type TestApp } from '../obsidian/plugin/testing/harness';

/* eslint-disable @typescript-eslint/no-explicit-any */
class HostPlugin extends Plugin {
  settings: Record<string, unknown> = {};
}

function plugin(app: any, id: string, name: string): HostPlugin {
  return new HostPlugin(app, { id, name, version: '1', minAppVersion: '1', author: '', description: '', dir: `.obsidian/plugins/${id}` } as any);
}

class ClassicTab extends PluginSettingTab {
  log: string[] = [];
  display(): void {
    this.log.push('display');
    this.containerEl.empty();
    this.containerEl.createEl('h2', { text: `Settings of ${this.name}` });
  }
  hide(): void {
    this.log.push('hide');
  }
}

class BuiltinTab extends SettingTab {
  constructor(app: any, id: string, name: string) {
    super(app);
    this.id = id;
    this.name = name;
  }
  display(): void {
    this.containerEl.setText(`built-in ${this.id}`);
  }
}

let test: TestApp;
const originalPhone = Platform.isPhone;

beforeEach(async () => {
  test = await createTestApp();
});

afterEach(() => {
  Platform.isPhone = originalPhone;
  vi.restoreAllMocks();
});

describe('SettingModal (plugin-loader §6.3, dom-and-css §7.4)', () => {
  it('builds the documented DOM, detached, and opens nothing', () => {
    const setting = test.app.setting;
    expect(setting.modalEl.classList.contains('mod-settings')).toBe(true);
    expect(setting.modalEl.classList.contains('mod-sidebar-layout')).toBe(true);
    expect(setting.containerEl.isConnected).toBe(false);
    expect([setting.isOpen, setting.activeTab, setting.lastTabId]).toEqual([false, null, '']);
    expect(setting.contentEl.classList.contains('vertical-tabs-container')).toBe(true);
    expect(setting.tabHeadersEl.matches('.modal-content > .vertical-tab-header[tabindex="-1"]')).toBe(true);
    expect(setting.tabContentContainer.matches('.modal-content > .vertical-tab-content-container[tabindex="-1"]')).toBe(true);
    expect(setting.tabHeadersEl.querySelector('.setting-search-container > .search-input-container.mod-raised > input[type="search"]')).not.toBeNull();
    expect(setting.tabHeadersEl.querySelector('.setting-search-results')).not.toBeNull();
    const sections = [...setting.tabHeadersEl.querySelectorAll('.vertical-tab-header-group-container > .vertical-tab-header-group > .vertical-tab-header-group-items')];
    expect(sections.map((el) => el.getAttribute('data-section'))).toEqual(['options', 'core-plugins', 'community-plugins']);
    expect(sections).toEqual([setting.tabContainer, setting.corePluginTabContainer, setting.communityPluginTabContainer]);
    expect(setting.titleEl.querySelector('.clickable-icon.modal-setting-back-button.mod-raised')).not.toBeNull();
  });

  it('addSettingTab creates the nav entry, calls update(), and sorts plugin tabs by name', () => {
    const setting = test.app.setting;
    const zeta = new ClassicTab(test.app, plugin(test.app, 'zeta-id', 'Zeta')) as any;
    const alpha = new ClassicTab(test.app, plugin(test.app, 'alpha-id', 'Alpha')) as any;
    const update = vi.spyOn(zeta, 'update');
    setting.addSettingTab(zeta);
    setting.addSettingTab(alpha);
    expect(update).toHaveBeenCalledTimes(1);
    // The array keeps insertion order; the sidebar is sorted by name.
    expect(setting.pluginTabs).toEqual([zeta, alpha]);
    expect([...setting.communityPluginTabContainer.children]).toEqual([alpha.navEl, zeta.navEl]);
    expect(zeta.navEl.matches('.vertical-tab-nav-item.tappable[data-setting-id="zeta-id"]')).toBe(true);
    // A community plugin's entry has a title and a chevron, no icon.
    expect([...zeta.navEl.children].map((el: Element) => el.className)).toEqual(['vertical-tab-nav-item-title', 'vertical-tab-nav-item-chevron']);
    expect(zeta.navEl.querySelector('.vertical-tab-nav-item-title').textContent).toBe('Zeta');

    const builtin = new BuiltinTab(test.app, 'about', 'About') as any;
    builtin.icon = 'lucide-info';
    setting.addSettingTab(builtin);
    // Merely extending SettingTab lands in the built-in section.
    expect(setting.settingTabs).toEqual([builtin]);
    expect(builtin.navEl.parentElement).toBe(setting.tabContainer);
    expect(builtin.navEl.firstElementChild.className).toBe('vertical-tab-nav-item-icon');
  });

  it('opens a tab: marks the entry, mounts the container, calls display() on every activation and hide() on leaving', () => {
    const setting = test.app.setting;
    const first = new ClassicTab(test.app, plugin(test.app, 'first', 'First')) as any;
    const second = new ClassicTab(test.app, plugin(test.app, 'second', 'Second')) as any;
    setting.addSettingTab(new BuiltinTab(test.app, 'about', 'About'));
    setting.addSettingTab(first);
    setting.addSettingTab(second);
    setting.open();
    expect(setting.isOpen).toBe(true);
    expect(setting.containerEl.isConnected).toBe(true);

    expect(setting.openTabById('first')).toBe(first);
    expect([setting.activeTab, setting.lastTabId]).toEqual([first, 'first']);
    expect(first.navEl.classList.contains('is-active')).toBe(true);
    expect(first.containerEl.parentElement).toBe(setting.tabContentContainer);
    expect(first.containerEl.querySelector('h2').textContent).toBe('Settings of First');

    setting.openTab(second);
    expect(first.log).toEqual(['display', 'hide']);
    expect(first.navEl.classList.contains('is-active')).toBe(false);
    expect(first.containerEl.isConnected).toBe(false);
    setting.openTab(first);
    expect(first.log).toEqual(['display', 'hide', 'display']);
    expect(setting.openTabById('nope')).toBeNull();

    setting.close();
    expect(first.log.at(-1)).toBe('hide');
    expect([setting.isOpen, setting.activeTab, setting.lastTabId]).toEqual([false, null, 'first']);
    expect(setting.containerEl.isConnected).toBe(false);
    // Reopening returns to the last tab.
    setting.open();
    expect(setting.activeTab).toBe(first);
    setting.close();
  });

  it('a field that holds the focus hears blur before its tab is emptied, on leaving the tab and on closing', () => {
    // Safari and Firefox send no `blur` to a focused element that is removed: a suggestion list
    // that hangs on the field would stay on the screen after the settings are gone.
    const setting = test.app.setting;
    const first = new ClassicTab(test.app, plugin(test.app, 'first', 'First')) as any;
    const second = new ClassicTab(test.app, plugin(test.app, 'second', 'Second')) as any;
    setting.addSettingTab(first);
    setting.addSettingTab(second);
    setting.open();
    const heard: boolean[] = [];
    const focusField = (tab: any): void => {
      const field = tab.containerEl.createEl('input') as HTMLInputElement;
      field.addEventListener('blur', () => heard.push(field.isConnected));
      field.focus();
      expect(document.activeElement).toBe(field);
    };
    setting.openTab(first);
    focusField(first);
    setting.openTab(second);
    expect(heard).toEqual([true]);
    focusField(second);
    setting.close();
    expect(heard).toEqual([true, true]);

    // The sidebar entry that asks for a switch keeps the focus: the arrow keys go on working.
    setting.open();
    setting.openTab(first);
    first.navEl.setAttribute('tabindex', '0');
    second.navEl.setAttribute('tabindex', '0');
    second.navEl.focus();
    expect(document.activeElement).toBe(second.navEl);
    setting.openTab(second);
    expect(document.activeElement).toBe(second.navEl);
    setting.close();
  });

  it('opens the first built-in tab when there is no last tab', () => {
    const setting = test.app.setting;
    const about = new BuiltinTab(test.app, 'about', 'About');
    setting.addSettingTab(new ClassicTab(test.app, plugin(test.app, 'p', 'P')));
    setting.addSettingTab(about);
    setting.open();
    expect(setting.activeTab).toBe(about);
    setting.close();
  });

  it('shows the list first on a phone and one tab at a time, with a way back', () => {
    Platform.isPhone = true;
    const setting = test.app.setting;
    const tab = new ClassicTab(test.app, plugin(test.app, 'p', 'P')) as any;
    setting.addSettingTab(tab);
    setting.open();
    expect(setting.activeTab).toBeNull();
    expect(setting.modalEl.classList.contains('is-tab-open')).toBe(false);
    tab.navEl.click();
    expect(setting.activeTab).toBe(tab);
    expect(setting.modalEl.classList.contains('is-tab-open')).toBe(true);
    expect(setting.tabTitleEl.textContent).toBe('P');
    setting.backButtonEl.click();
    expect(setting.activeTab).toBeNull();
    expect(tab.log).toEqual(['display', 'hide']);
    expect(setting.tabTitleEl.textContent).toBe('Settings');
    setting.close();
  });

  it('removes a tab from both lists and closes it when it is the open one', () => {
    const setting = test.app.setting;
    const about = new BuiltinTab(test.app, 'about', 'About');
    const tab = new ClassicTab(test.app, plugin(test.app, 'p', 'P')) as any;
    setting.addSettingTab(about);
    setting.addSettingTab(tab);
    setting.open();
    setting.openTab(tab);
    setting.removeSettingTab(tab);
    expect(setting.pluginTabs).toEqual([]);
    expect(tab.navEl.isConnected).toBe(false);
    expect(tab.log).toEqual(['display', 'hide']);
    expect(setting.activeTab).toBe(about);
    setting.close();
  });

  it('survives a tab whose display() throws', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const setting = test.app.setting;
    const broken = new (class extends PluginSettingTab {
      display(): void {
        throw new Error('tab boom');
      }
    })(test.app, plugin(test.app, 'broken', 'Broken'));
    setting.addSettingTab(broken);
    setting.open();
    expect(() => setting.openTab(broken)).not.toThrow();
    expect(broken.containerEl.textContent).toContain('tab boom');
    expect(error).toHaveBeenCalled();
    setting.close();
  });

  it('re-renders the open tab when it calls update(), without looping', () => {
    const setting = test.app.setting;
    let displays = 0;
    const tab = new (class extends PluginSettingTab {
      display(): void {
        displays++;
        // Some tabs refresh themselves from inside display().
        this.update();
      }
    })(test.app, plugin(test.app, 'loop', 'Loop'));
    setting.addSettingTab(tab);
    // The only tab, so opening the modal opens it.
    setting.open();
    expect(displays).toBe(1);
    tab.update();
    expect(displays).toBe(2);
    setting.close();
    tab.update();
    expect(displays).toBe(2);
  });

  it('keeps exactly one sidebar entry in the tab order and moves between entries with the arrow keys', () => {
    const setting = test.app.setting;
    const a = new BuiltinTab(test.app, 'a', 'A') as any;
    const b = new BuiltinTab(test.app, 'b', 'B') as any;
    setting.addSettingTab(a);
    setting.addSettingTab(b);
    setting.open();
    expect([a.navEl.getAttribute('tabindex'), b.navEl.getAttribute('tabindex')]).toEqual(['0', '-1']);
    a.navEl.focus();
    a.navEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(b.navEl);
    b.navEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(setting.activeTab).toBe(b);
    expect([a.navEl.getAttribute('tabindex'), b.navEl.getAttribute('tabindex')]).toEqual(['-1', '0']);
    expect(b.navEl.getAttribute('aria-selected')).toBe('true');
    setting.close();
  });

  it('finds tabs and declared settings through the search box', () => {
    const setting = test.app.setting;
    const declared = new (class extends SettingTab {
      id = 'declared';
      name = 'Declared';
      getSettingDefinitions(): O.SettingDefinitionItem[] {
        return [
          { name: 'Fold heading', desc: 'collapse sections', control: { type: 'toggle', key: 'foldHeading' } },
          { type: 'group', heading: 'More', items: [{ name: 'Tab width', aliases: ['indent'], control: { type: 'slider', key: 'tabSize', min: 2, max: 8, step: 1 } }] },
          { name: 'Secret', searchable: false, control: { type: 'toggle', key: 'vimMode' } },
        ];
      }
    })(test.app);
    setting.addSettingTab(declared);
    setting.addSettingTab(new BuiltinTab(test.app, 'about', 'About'));
    setting.open();
    const search = (text: string): string[] => {
      setting.searchInputEl.value = text;
      setting.searchInputEl.dispatchEvent(new Event('input'));
      return [...setting.searchResultsEl.querySelectorAll('.vertical-tab-nav-item-title')].map((el) => el.textContent ?? '');
    };
    expect(search('abo')).toEqual(['About']);
    expect(search('indent')).toEqual(['Declared › Tab width']);
    expect(search('collapse')).toEqual(['Declared › Fold heading']);
    expect(search('secret')).toEqual([]);
    expect(setting.searchResultsEl.textContent).toContain('No settings found');
    search('fold');
    (setting.searchResultsEl.querySelector('.vertical-tab-nav-item') as HTMLElement).click();
    expect(setting.activeTab).toBe(declared);
    expect(search('')).toEqual([]);
    setting.close();
  });
});

describe('SettingTab and the declarative renderer (typings 1.13+, plugin-loader §6.3)', () => {
  it('renders declared controls bound to the vault config', () => {
    const tab = new (class extends SettingTab {
      id = 'declared';
      name = 'Declared';
      getSettingDefinitions(): O.SettingDefinitionItem[] {
        return [
          { name: 'Line numbers', desc: 'Gutter', control: { type: 'toggle', key: 'showLineNumber' } },
          {
            type: 'group',
            heading: 'Group heading',
            items: [
              { name: 'Mode', control: { type: 'dropdown', key: 'defaultViewMode', options: { source: 'Editing', preview: 'Reading' } } },
              { name: 'Width', control: { type: 'slider', key: 'tabSize', min: 2, max: 8, step: 1 } },
              { name: 'Folder', visible: () => test.vault.getConfig('newFileLocation') === 'folder', control: { type: 'text', key: 'newFileFolderPath' } },
            ],
          },
        ];
      }
    })(test.app) as any;
    test.app.setting.addSettingTab(tab);
    expect(tab.settingItems).toHaveLength(2);
    test.app.setting.open();
    test.app.setting.openTab(tab);
    const rows = [...tab.containerEl.querySelectorAll('.setting-item:not(.setting-item-heading)')] as HTMLElement[];
    expect(rows.map((row) => row.querySelector('.setting-item-name')?.textContent)).toEqual(['Line numbers', 'Mode', 'Width', 'Folder']);
    expect(tab.containerEl.querySelector('.setting-group .setting-item-heading .setting-item-name').textContent).toBe('Group heading');

    (rows[0]!.querySelector('.checkbox-container') as HTMLElement).click();
    expect(test.vault.config.showLineNumber).toBe(true);
    const select = rows[1]!.querySelector('select') as HTMLSelectElement;
    expect(select.value).toBe('source');
    select.value = 'preview';
    select.dispatchEvent(new Event('change'));
    expect(test.vault.config.defaultViewMode).toBe('preview');
    const slider = rows[2]!.querySelector('input[type="range"]') as HTMLInputElement;
    expect(slider.value).toBe('4');

    // `visible` is re-evaluated in place by refreshDomState().
    expect(rows[3]!.style.display).toBe('none');
    test.vault.setConfig('newFileLocation', 'folder');
    tab.refreshDomState();
    expect(rows[3]!.style.display).not.toBe('none');
    expect(tab.getElementForDefinition(tab.settingItems[0])).toBe(rows[0]);
    expect(tab.getDefinitionForElement(rows[0])).toBe(tab.settingItems[0]);
    test.app.setting.close();
  });

  it('validates before persisting and shows the message on the row', async () => {
    const tab = new (class extends PluginSettingTab {
      getSettingDefinitions(): O.SettingDefinitionItem[] {
        return [{ name: 'Name', control: { type: 'text', key: 'name', validate: (value: string) => (value.includes(' ') ? 'No spaces' : undefined) } }];
      }
    })(test.app, plugin(test.app, 'v', 'V')) as any;
    const save = vi.spyOn(tab.plugin, 'saveData').mockResolvedValue(undefined);
    tab.update();
    tab.renderTab();
    const input = tab.containerEl.querySelector('input') as HTMLInputElement;
    input.value = 'has space';
    input.dispatchEvent(new Event('input'));
    await Promise.resolve();
    await Promise.resolve();
    expect(tab.containerEl.querySelector('.setting-item').classList.contains('is-invalid')).toBe(true);
    expect(tab.containerEl.textContent).toContain('No spaces');
    expect(save).not.toHaveBeenCalled();
    input.value = 'fine';
    input.dispatchEvent(new Event('input'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // PluginSettingTab reads and writes plugin.settings and saves the whole object.
    expect(tab.plugin.settings).toEqual({ name: 'fine' });
    expect(save).toHaveBeenCalledWith({ name: 'fine' });
    expect(tab.getControlValue('name')).toBe('fine');
    expect(tab.containerEl.querySelector('.setting-item').classList.contains('is-invalid')).toBe(false);
  });

  it('supports render, action, list and page definitions', () => {
    const calls: string[] = [];
    const page = new (class extends SettingPage {
      display(): void {
        this.containerEl.setText('custom page body');
      }
      hide(): void {
        calls.push('page hidden');
      }
    })();
    const tab = new (class extends SettingTab {
      id = 'mixed';
      name = 'Mixed';
      getSettingDefinitions(): O.SettingDefinitionItem[] {
        return [
          { name: 'Rendered', render: (setting) => (setting.addButton((button) => button.setButtonText('Press')), () => calls.push('cleanup')) },
          { name: 'Action', action: (_el, index) => calls.push(`action ${index}`) },
          { type: 'list', heading: 'Items', items: [{ name: 'One' }, { name: 'Two' }], onDelete: (index) => calls.push(`delete ${index}`), addItem: { name: 'Add item', action: () => calls.push('add') } },
          { type: 'list', heading: 'Empty', items: [], emptyState: 'Nothing here' },
          { type: 'page', name: 'Sub page', items: [{ name: 'Inside', control: { type: 'toggle', key: 'vimMode' } }] },
          { type: 'page', name: 'Custom page', page: () => page },
        ];
      }
    })(test.app) as any;
    tab.update();
    tab.renderTab();
    const el = tab.containerEl as HTMLElement;
    const row = (name: string): HTMLElement => [...el.querySelectorAll<HTMLElement>('.setting-item')].find((item) => item.querySelector('.setting-item-name')?.textContent === name)!;
    expect(row('Rendered').querySelector('button')?.textContent).toBe('Press');
    row('Action').click();
    (row('Two').querySelector('.extra-setting-button') as HTMLElement).click();
    (row('Items').querySelector('.extra-setting-button') as HTMLElement).click();
    expect(calls).toEqual(['action 1', 'delete 1', 'add']);
    expect(el.textContent).toContain('Nothing here');

    row('Sub page').click();
    expect(calls).toContain('cleanup');
    expect(el.querySelector('.setting-page-title')?.textContent).toBe('Sub page');
    expect(row('Inside')).toBeDefined();
    (el.querySelector('.setting-page-back-button') as HTMLElement).click();
    expect(row('Rendered')).toBeDefined();

    row('Custom page').click();
    expect(el.textContent).toContain('custom page body');
    expect(page.title).toBe('Custom page');
    (el.querySelector('.setting-page-back-button') as HTMLElement).click();
    expect(calls.at(-1)).toBe('page hidden');
    expect(row('Custom page')).toBeDefined();
  });

  it('falls back to display() for a classic tab and has harmless defaults', () => {
    const tab = new ClassicTab(test.app, plugin(test.app, 'c', 'C')) as any;
    expect(tab.getSettingDefinitions()).toEqual([]);
    tab.update();
    tab.renderTab();
    expect(tab.log).toEqual(['display']);
    expect(tab.refreshDomState()).toBeUndefined();
    const binding = new BuiltinTab(test.app, 'x', 'X').getControlBinding('tabSize');
    expect(binding.value).toBe(4);
    binding.onChange(6);
    expect(test.vault.config.tabSize).toBe(6);
  });
});
