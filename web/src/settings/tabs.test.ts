import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../obsidian/ui/modal', () => import('../obsidian/plugin/testing/fake-ui'));
vi.mock('../obsidian/ui/setting', () => import('../obsidian/plugin/testing/fake-ui'));
vi.mock('../obsidian/ui/notice', () => import('../obsidian/plugin/testing/fake-ui'));
vi.mock('../obsidian/markdown/renderer', () => import('../obsidian/plugin/testing/fake-ui'));

import { Platform } from '../obsidian/base/platform';
import type { InternalPluginDefinition } from '../obsidian/internal';
import { registerBuiltins } from '../obsidian/plugin/builtins';
import { Plugin } from '../obsidian/plugin/plugin';
import { PluginSettingTab } from '../obsidian/plugin/setting-tab';
import { MarkdownRenderer, Modal, Notice } from '../obsidian/plugin/testing/fake-ui';
import { createTestApp, pluginFiles, pluginSource, tick, type TestApp, type TestAppOptions } from '../obsidian/plugin/testing/harness';
import { rgbToHex } from './tabs/appearance';
import { hotkeyFromEvent } from './tabs/hotkeys';

/* eslint-disable @typescript-eslint/no-explicit-any */
const RAW = 'https://raw.githubusercontent.com';
const GH = 'https://github.com';
const MOD = Platform.isMacOS ? { metaKey: true } : { ctrlKey: true };

async function open(tabId: string, options: TestAppOptions = {}): Promise<TestApp & { el: HTMLElement }> {
  const test = await createTestApp({ builtins: { plugin: registerBuiltins }, ...options });
  test.app.setting.open();
  const tab = test.app.setting.openTabById(tabId);
  return { ...test, el: tab.containerEl };
}

function row(el: ParentNode, name: string): HTMLElement {
  const found = [...el.querySelectorAll<HTMLElement>('.setting-item')].find((item) => item.querySelector('.setting-item-name')?.textContent === name);
  if (!found) throw new Error(`no setting named "${name}"`);
  return found;
}

function choose(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event('change'));
}

function type(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input'));
}

function button(el: ParentNode, text: string): HTMLElement {
  const found = [...el.querySelectorAll<HTMLElement>('button')].find((candidate) => candidate.textContent === text);
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

beforeEach(() => {
  (window as any).pluginLog = [];
  Notice.reset();
  Modal.openModals = [];
  MarkdownRenderer.calls = [];
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Editor tab', () => {
  it('binds its controls to the vault config', async () => {
    const { el, vault } = await open('editor');
    expect([...el.querySelectorAll('.setting-item-heading .setting-item-name')].map((item) => item.textContent)).toEqual(['Behavior', 'Display', 'Editing', 'Advanced']);
    (row(el, 'Vim key bindings').querySelector('.checkbox-container') as HTMLElement).click();
    expect(vault.config.vimMode).toBe(true);
    // A boolean in the file, a two-way choice on screen.
    const mode = row(el, 'Default editing mode').querySelector('select') as HTMLSelectElement;
    expect(mode.value).toBe('on');
    choose(mode, 'off');
    expect(vault.config.livePreview).toBe(false);
    choose(row(el, 'Default view for new tabs').querySelector('select') as HTMLSelectElement, 'preview');
    expect(vault.config.defaultViewMode).toBe('preview');
    const tabSize = row(el, 'Indent visual width').querySelector('input[type="range"]') as HTMLInputElement;
    type(tabSize, '2');
    expect(vault.config.tabSize).toBe(2);
    expect(document.body.style.getPropertyValue('--indent-size')).toBe('2');
  });
});

describe('Files and links tab', () => {
  it('maps the derived controls onto their config keys', async () => {
    const { el, vault } = await open('file');
    (row(el, 'Use [[Wikilinks]]').querySelector('.checkbox-container') as HTMLElement).click();
    expect(vault.config.useMarkdownLinks).toBe(true);

    const folderRow = row(el, 'Folder to create new notes in');
    expect(folderRow.style.display).toBe('none');
    choose(row(el, 'Default location for new notes').querySelector('select') as HTMLSelectElement, 'folder');
    expect(vault.config.newFileLocation).toBe('folder');
    expect(folderRow.style.display).not.toBe('none');
    type(folderRow.querySelector('input') as HTMLInputElement, '/Inbox/New/');
    expect(vault.config.newFileFolderPath).toBe('Inbox/New');

    const attachments = row(el, 'Default location for new attachments').querySelector('select') as HTMLSelectElement;
    expect(attachments.value).toBe('root');
    choose(attachments, 'current');
    expect(vault.config.attachmentFolderPath).toBe('./');
    choose(attachments, 'subfolder');
    expect(vault.config.attachmentFolderPath).toBe('./Attachments');
    type(row(el, 'Subfolder name').querySelector('input') as HTMLInputElement, 'media');
    expect(vault.config.attachmentFolderPath).toBe('./media');
    choose(attachments, 'folder');
    type(row(el, 'Attachment folder path').querySelector('input') as HTMLInputElement, 'Files/Images');
    expect(vault.config.attachmentFolderPath).toBe('Files/Images');

    const excluded = row(el, 'Excluded files').querySelector('textarea') as HTMLTextAreaElement;
    type(excluded, 'Archive/\n\n /^Private/ \n');
    expect(vault.config.userIgnoreFilters).toEqual(['Archive/', '/^Private/']);
    type(excluded, '  \n');
    expect(vault.config.userIgnoreFilters).toBeNull();

    // `system` has no meaning behind a browser and is shown as the vault trash.
    const trash = row(el, 'Deleted files').querySelector('select') as HTMLSelectElement;
    expect(trash.value).toBe('local');
    choose(trash, 'none');
    expect(vault.config.trashOption).toBe('none');
  });
});

describe('Appearance tab', () => {
  const files = {
    '.obsidian/themes/Moon/manifest.json': '{"name":"Moon"}',
    '.obsidian/themes/Moon/theme.css': '.moon {}',
    '.obsidian/snippets/tweak.css': '.tweak {}',
  };

  it('changes scheme, accent, theme, fonts, font size, interface switches and snippets', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const test = await createTestApp({ builtins: { plugin: registerBuiltins }, files });
    await test.app.customCss.loaded;
    test.app.setting.open();
    const el = test.app.setting.openTabById('appearance').containerEl as HTMLElement;
    const { app, vault } = test;

    choose(row(el, 'Base color scheme').querySelector('select') as HTMLSelectElement, 'obsidian');
    expect([vault.config.theme, app.isDarkMode()]).toEqual(['obsidian', true]);

    const accent = row(el, 'Accent color').querySelector('input[type="color"]') as HTMLInputElement;
    type(accent, '#336699');
    expect(vault.config.accentColor).toBe('#336699');
    (row(el, 'Accent color').querySelector('.extra-setting-button') as HTMLElement).click();
    expect(vault.config.accentColor).toBe('');

    const theme = row(el, 'Theme').querySelector('select') as HTMLSelectElement;
    expect([...theme.options].map((option) => option.value)).toEqual(['', 'Moon']);
    choose(theme, 'Moon');
    await vi.advanceTimersByTimeAsync(10);
    expect([vault.config.cssTheme, app.customCss.styleEl.textContent]).toEqual(['Moon', '.moon {}']);

    type(row(el, 'Text font').querySelector('input') as HTMLInputElement, ' Inter ');
    await vi.advanceTimersByTimeAsync(500);
    expect(vault.config.textFontFamily).toBe('Inter');
    expect(document.body.style.getPropertyValue('--font-text-override')).toBe('Inter');

    type(row(el, 'Font size').querySelector('input[type="range"]') as HTMLInputElement, '20');
    expect(app.getBaseFontSize()).toBe(20);
    (row(el, 'Font size').querySelector('.extra-setting-button') as HTMLElement).click();
    expect(app.getBaseFontSize()).toBe(16);

    (row(el, 'Show ribbon').querySelector('.checkbox-container') as HTMLElement).click();
    expect(vault.config.showRibbon).toBe(false);
    expect(document.body.classList.contains('show-ribbon')).toBe(false);

    (row(el, 'tweak').querySelector('.checkbox-container') as HTMLElement).click();
    await vi.advanceTimersByTimeAsync(10);
    expect(vault.config.enabledCssSnippets).toEqual(['tweak']);
    expect(app.customCss.extraStyleEls.map((style: HTMLElement) => style.textContent)).toEqual(['.tweak {}']);
  });
});

describe('Hotkeys tab', () => {
  it('lists commands with their hotkeys, filters, and marks conflicts', async () => {
    const { app, el } = await open('hotkeys');
    app.commands.addCommand({ id: 'test:one', name: 'Test one', hotkeys: [{ modifiers: ['Mod'], key: 'k' }], callback() {} });
    app.commands.addCommand({ id: 'test:two', name: 'Test two', hotkeys: [{ modifiers: ['Mod'], key: 'K' }], callback() {} });
    app.setting.activeTab.display();
    const names = (): string[] => [...el.querySelectorAll('.hotkey-list-container .setting-item-name')].map((item) => item.textContent ?? '');
    expect(names()).toEqual(expect.arrayContaining(['Open settings', 'Test one', 'Test two']));
    expect(row(el, 'Open settings').querySelector('.setting-command-hotkeys .setting-hotkey')?.textContent).toBe(Platform.isMacOS ? '⌘ ,' : 'Ctrl + ,');
    expect(row(el, 'Open help').querySelector('.setting-hotkey.mod-empty')).not.toBeNull();
    // The same chord on two commands is a conflict, whatever the letter case.
    expect(row(el, 'Test one').querySelector('.setting-hotkey.has-conflict')?.getAttribute('aria-label')).toBe('This hotkey conflicts with “Test two”');

    type(el.querySelector('input[type="search"]') as HTMLInputElement, 'test tw');
    expect(names()).toEqual(['Test two']);
    expect(el.querySelector('.setting-item-heading .setting-item-description')?.textContent).toMatch(/^1 of \d+ commands$/);
    type(el.querySelector('input[type="search"]') as HTMLInputElement, '');
    (el.querySelector('.setting-item-heading .extra-setting-button') as HTMLElement).click();
    expect(names()).toEqual(['Test one', 'Test two']);
  });

  it('records a chord, saves it, and neither runs a command nor closes the modal meanwhile', async () => {
    const { app, el, adapter } = await open('hotkeys');
    const run = vi.fn();
    app.commands.addCommand({ id: 'test:target', name: 'Target', callback() {} });
    app.commands.addCommand({ id: 'test:other', name: 'Other', hotkeys: [{ modifiers: ['Mod', 'Shift'], key: 'y' }], callback: run });
    app.setting.activeTab.display();
    (row(el, 'Target').querySelector('.setting-add-hotkey-button') as HTMLElement).click();
    expect(row(el, 'Target').querySelector('.setting-hotkey.mod-active')?.textContent).toBe('Press hotkey…');

    // A modifier alone records nothing; the chord of another command is captured, not executed.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true, cancelable: true }));
    expect(app.setting.activeTab.recording).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Y', code: 'KeyY', shiftKey: true, cancelable: true, ...MOD }));
    expect(run).not.toHaveBeenCalled();
    expect(app.setting.activeTab.recording).toBeNull();
    expect(app.hotkeyManager.getHotkeys('test:target')).toEqual([{ modifiers: ['Mod', 'Shift'], key: 'Y' }]);
    await tick();
    expect(JSON.parse(adapter.files.get('.obsidian/hotkeys.json')!.data)).toEqual({ 'test:target': [{ modifiers: ['Mod', 'Shift'], key: 'Y' }] });
    expect(row(el, 'Target').querySelector('.setting-hotkey.has-conflict')).not.toBeNull();

    // Escape cancels a recording instead of closing the settings.
    (row(el, 'Target').querySelector('.setting-add-hotkey-button') as HTMLElement).click();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(app.setting.isOpen).toBe(true);
    expect(app.hotkeyManager.getHotkeys('test:target')).toHaveLength(1);

    // Restore brings the defaults (here: none) back.
    (row(el, 'Target').querySelector('.setting-restore-hotkey-button') as HTMLElement).click();
    expect(app.hotkeyManager.getHotkeys('test:target')).toBeUndefined();
  });

  it('removing a default hotkey stores an override without it', async () => {
    const { app, el } = await open('hotkeys');
    (row(el, 'Open settings').querySelector('.setting-delete-hotkey') as HTMLElement).click();
    expect(app.hotkeyManager.getHotkeys('app:open-settings')).toEqual([]);
    expect(row(el, 'Open settings').querySelector('.setting-hotkey.mod-empty')).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', cancelable: true, ...MOD }));
    expect(app.hotkeyManager.printHotkeyForCommand('app:open-settings')).toBe('');
  });

  it('turns key presses into stored hotkeys', () => {
    const event = (init: KeyboardEventInit): KeyboardEvent => new KeyboardEvent('keydown', init);
    expect(hotkeyFromEvent(event({ key: 'Meta', metaKey: true }))).toBeNull();
    expect(hotkeyFromEvent(event({ key: 'p', code: 'KeyP', ...MOD }))).toEqual({ modifiers: ['Mod'], key: 'P' });
    // Shift+1 types "!", the hotkey is the physical key.
    expect(hotkeyFromEvent(event({ key: '!', code: 'Digit1', shiftKey: true, altKey: true }))).toEqual({ modifiers: ['Alt', 'Shift'], key: '1' });
    expect(hotkeyFromEvent(event({ key: 'F2' }))).toEqual({ modifiers: [], key: 'F2' });
  });
});

describe('Core plugins tab', () => {
  it('toggles core plugins and links to their options', async () => {
    const events: string[] = [];
    const definition: InternalPluginDefinition = {
      id: 'daily-notes',
      name: 'Daily notes',
      description: 'A note per day.',
      defaultOn: false,
      create: (app, manifest) =>
        new (class extends Plugin {
          onload(): void {
            events.push('on');
            this.addSettingTab(
              new (class extends PluginSettingTab {
                display(): void {}
              })(this.app, this),
            );
          }
          onunload(): void {
            events.push('off');
          }
        })(app, manifest),
    };
    const { app, el } = await open('plugins', { corePlugins: [definition] });
    expect(row(el, 'Daily notes').querySelector('.setting-item-description')?.textContent).toBe('A note per day.');
    expect(row(el, 'Daily notes').querySelector('.extra-setting-button')).toBeNull();
    (row(el, 'Daily notes').querySelector('.checkbox-container') as HTMLElement).click();
    await tick();
    expect(events).toEqual(['on']);
    expect(app.internalPlugins.config['daily-notes']).toBe(true);
    (row(el, 'Daily notes').querySelector('.extra-setting-button') as HTMLElement).click();
    expect(app.setting.activeTab.id).toBe('daily-notes');
  });
});

describe('Community plugins tab', () => {
  const files = {
    ...pluginFiles('alpha', pluginSource(`log.push('alpha on'); this.addSettingTab(new (class extends obsidian.PluginSettingTab { display() {} })(this.app, this));`), {}, { name: 'Alpha', version: '1.0.0' }),
    ...pluginFiles('beta', pluginSource(`throw new Error('beta is broken');`), {}, { name: 'Beta' }),
    ...pluginFiles('desk', pluginSource(''), {}, { name: 'Desk', isDesktopOnly: true }),
  };

  it('shows only the switch while Restricted mode is on, and turns plugins on from there', async () => {
    const { app, el } = await open('community-plugins', { files: { ...files, '.obsidian/community-plugins.json': '["alpha"]' }, pluginsAllowed: false });
    expect(el.textContent).toContain('Restricted mode is on');
    expect(el.querySelector('.installed-plugins-container')).toBeNull();
    button(el, 'Turn on community plugins').click();
    await tick(10);
    expect(app.plugins.isEnabled()).toBe(true);
    expect((window as any).pluginLog).toEqual(['alpha on']);
    expect(el.querySelector('.installed-plugins-container')).not.toBeNull();
  });

  it('lists installed plugins and enables, reports failures, opens options, uninstalls', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, el, adapter } = await open('community-plugins', { files });
    const list = (): HTMLElement => el.querySelector('.installed-plugins-container') as HTMLElement;
    expect([...list().querySelectorAll('.setting-item-name')].map((item) => item.textContent)).toEqual(['Alpha', 'Beta', 'Desk']);
    expect(row(list(), 'Alpha').textContent).toContain('Version 1.0.0');
    expect(row(list(), 'Desk').textContent).toContain('needs the desktop app');
    expect(row(list(), 'Desk').querySelector('.checkbox-container')?.classList.contains('is-disabled')).toBe(true);

    (row(list(), 'Alpha').querySelector('.checkbox-container') as HTMLElement).click();
    await tick(10);
    expect((window as any).pluginLog).toEqual(['alpha on']);
    expect(app.plugins.enabledPlugins.has('alpha')).toBe(true);
    expect(row(list(), 'Alpha').querySelector('.checkbox-container')?.classList.contains('is-enabled')).toBe(true);

    (row(list(), 'Beta').querySelector('.checkbox-container') as HTMLElement).click();
    await tick(10);
    expect(row(list(), 'Beta').textContent).toContain('Failed to load: beta is broken');
    expect(row(list(), 'Beta').querySelector('.checkbox-container')?.classList.contains('is-enabled')).toBe(false);

    type(el.querySelector('.setting-item-heading input[type="search"]') as HTMLInputElement, 'alp');
    expect([...list().querySelectorAll('.setting-item-name')].map((item) => item.textContent)).toEqual(['Alpha']);

    (row(list(), 'Alpha').querySelector('.extra-setting-button[aria-label="Uninstall"]') as HTMLElement).click();
    const confirmModal = Modal.openModals.at(-1)!;
    expect(confirmModal.contentEl.textContent).toContain('Uninstall “Alpha”?');
    (confirmModal.modalEl.querySelector('button.mod-warning') as HTMLElement).click();
    await tick(10);
    expect(app.plugins.manifests.alpha).toBeUndefined();
    expect(adapter.files.has('.obsidian/plugins/alpha/main.js')).toBe(false);
    expect(app.setting.pluginTabs).toEqual([]);
  });

  it('opens the options of a running plugin and offers updates found by the check', async () => {
    const { app, el, api } = await open('community-plugins', { files: { ...files, '.obsidian/community-plugins.json': '["alpha"]' } });
    const list = (): HTMLElement => el.querySelector('.installed-plugins-container') as HTMLElement;
    api.routes = {
      [`${RAW}/obsidianmd/obsidian-releases/HEAD/community-plugins.json`]: JSON.stringify([{ id: 'alpha', name: 'Alpha', author: 'A', description: '', repo: 'a/alpha' }]),
      [`${RAW}/a/alpha/HEAD/manifest.json`]: JSON.stringify({ id: 'alpha', name: 'Alpha', version: '1.5.0' }),
    };
    button(el, 'Check for updates').click();
    await tick(20);
    expect(button(list(), 'Update to 1.5.0')).toBeDefined();
    (row(list(), 'Alpha').querySelector('.extra-setting-button[aria-label="Options"]') as HTMLElement).click();
    expect(app.setting.activeTab.id).toBe('alpha');
  });
});

describe('the registry browsers', () => {
  const registry = {
    [`${RAW}/obsidianmd/obsidian-releases/HEAD/community-plugins.json`]: JSON.stringify([
      { id: 'zebra', name: 'Zebra', author: 'Zed', description: 'Stripes for your notes', repo: 'zed/zebra' },
      { id: 'apple', name: 'Apple', author: 'Ann', description: 'Fruit', repo: 'ann/apple' },
      { id: 'deskonly', name: 'Desk only', author: 'Dan', description: 'Needs Node', repo: 'dan/desk' },
    ]),
    [`${RAW}/obsidianmd/obsidian-releases/HEAD/community-plugin-stats.json`]: JSON.stringify({ zebra: { downloads: 5000, updated: 2 }, apple: { downloads: 10, updated: 9 } }),
    [`${RAW}/zed/zebra/HEAD/manifest.json`]: JSON.stringify({ id: 'zebra', name: 'Zebra', version: '3.0.0', minAppVersion: '1.0.0' }),
    [`${RAW}/zed/zebra/HEAD/README.md`]: '# Zebra\nreadme text',
    [`${GH}/zed/zebra/releases/download/3.0.0/manifest.json`]: JSON.stringify({ id: 'zebra', name: 'Zebra', version: '3.0.0', minAppVersion: '1.0.0' }),
    [`${GH}/zed/zebra/releases/download/3.0.0/main.js`]: pluginSource(`log.push('zebra on');`),
    [`${RAW}/dan/desk/HEAD/manifest.json`]: JSON.stringify({ id: 'deskonly', name: 'Desk only', version: '1.0.0', isDesktopOnly: true }),
  };

  async function browse(): Promise<TestApp & { modal: any; el: HTMLElement }> {
    const test = await open('community-plugins');
    test.api.routes = { ...registry };
    button(test.el, 'Browse').click();
    const modal = Modal.openModals.at(-1) as any;
    await tick(10);
    return { ...test, modal, el: modal.modalEl };
  }

  const cards = (el: HTMLElement): string[] => [...el.querySelectorAll('.community-item-name')].map((item) => item.textContent ?? '');

  it('lists, sorts and filters the plugin registry without fetching any plugin', async () => {
    const { el, api } = await browse();
    expect(el.classList.contains('mod-community-modal')).toBe(true);
    // Most downloads first.
    expect(cards(el)).toEqual(['Zebra', 'Apple', 'Desk only']);
    expect(el.querySelector('.community-item-downloads')?.textContent).toBe('5,000 downloads');
    choose(el.querySelector('select.dropdown') as HTMLSelectElement, 'name');
    expect(cards(el)).toEqual(['Apple', 'Desk only', 'Zebra']);
    type(el.querySelector('input[type="search"]') as HTMLInputElement, 'stripes');
    expect(cards(el)).toEqual(['Zebra']);
    expect(el.querySelector('.community-modal-search-summary')?.textContent).toBe('Showing 1 of 1');
    type(el.querySelector('input[type="search"]') as HTMLInputElement, 'no such thing');
    expect(el.textContent).toContain('Nothing matches your search.');
    expect(api.requested.every((url: string) => url.includes('obsidian-releases'))).toBe(true);
  });

  it('shows details with the README, installs only on request, then enables', async () => {
    const { el, app, api, adapter } = await browse();
    (el.querySelector('.community-item[data-key="zebra"]') as HTMLElement).click();
    await tick(20);
    expect(el.querySelector('.community-modal-info-name')?.textContent).toBe('Zebra');
    expect(el.querySelector('.community-modal-info-version')?.textContent).toBe('Version 3.0.0');
    expect(MarkdownRenderer.calls).toEqual([['# Zebra\nreadme text', '']]);
    expect(api.requested.some((url: string) => url.includes('/releases/download/'))).toBe(false);
    expect(adapter.files.has('.obsidian/plugins/zebra/main.js')).toBe(false);

    button(el, 'Install').click();
    await tick(30);
    expect(adapter.files.has('.obsidian/plugins/zebra/main.js')).toBe(true);
    expect((window as any).pluginLog).toEqual([]);
    expect(el.querySelector('.community-item[data-key="zebra"] .community-item-badge')?.textContent).toBe('Installed');
    button(el, 'Enable').click();
    await tick(30);
    expect((window as any).pluginLog).toEqual(['zebra on']);
    expect(app.plugins.enabledPlugins.has('zebra')).toBe(true);
    button(el, 'Disable').click();
    await tick(30);
    expect(app.plugins.plugins.zebra).toBeUndefined();
    expect(button(el, 'Uninstall')).toBeDefined();
  });

  it('shows a desktop-only plugin as unsupported, with the reason, and will not install it', async () => {
    const { el } = await browse();
    (el.querySelector('.community-item[data-key="deskonly"]') as HTMLElement).click();
    await tick(20);
    expect(el.querySelector('.community-modal-info-notes')?.textContent).toContain('needs the desktop app');
    expect((button(el, 'Install') as HTMLButtonElement).disabled).toBe(true);
  });

  it('reports a registry that cannot be reached and offers a retry', async () => {
    const test = await open('community-plugins');
    button(test.el, 'Browse').click();
    const modal = Modal.openModals.at(-1) as any;
    await tick(10);
    expect(modal.modalEl.textContent).toContain('The list could not be loaded');
    test.api.routes = { ...registry };
    button(modal.modalEl, 'Try again').click();
    await tick(10);
    expect(cards(modal.modalEl)).toHaveLength(3);
  });

  it('opens straight on a plugin for obsidian://show-plugin', async () => {
    const test = await createTestApp({ builtins: { plugin: registerBuiltins } });
    test.api.routes = { ...registry };
    test.workspace.protocolHandler.dispatch({ action: 'show-plugin', id: 'Zebra' });
    await tick(30);
    const modal = Modal.openModals.at(-1) as any;
    expect(modal.modalEl.querySelector('.community-modal-info-name')?.textContent).toBe('Zebra');
    expect(modal.modalEl.querySelector('.community-item.is-selected')?.getAttribute('data-key')).toBe('zebra');
  });

  it('browses themes: screenshot, install and use, uninstall', async () => {
    const test = await open('appearance');
    await test.app.customCss.loaded;
    const manifest = JSON.stringify({ name: 'Sunrise', version: '1.0.0' });
    test.api.routes = {
      [`${RAW}/obsidianmd/obsidian-releases/HEAD/community-css-themes.json`]: JSON.stringify([
        { name: 'Sunrise', author: 'Sol', repo: 'sol/sunrise', screenshot: 'shot.png', modes: ['dark', 'light'] },
        { name: 'Midnight', author: 'Luna', repo: 'luna/midnight', modes: ['dark'] },
      ]),
      [`${RAW}/sol/sunrise/HEAD/manifest.json`]: manifest,
      [`${RAW}/sol/sunrise/HEAD/README.md`]: 'A warm theme.',
      [`${GH}/sol/sunrise/releases/download/1.0.0/manifest.json`]: manifest,
      [`${GH}/sol/sunrise/releases/download/1.0.0/theme.css`]: 'body { --sunrise: 1; }',
    };
    button(test.el, 'Manage').click();
    const modal = Modal.openModals.at(-1) as any;
    await tick(10);
    const el = modal.modalEl as HTMLElement;
    expect(cards(el)).toEqual(['Midnight', 'Sunrise']);
    const shot = el.querySelector('.community-item[data-key="Sunrise"] img') as HTMLImageElement;
    expect(shot.getAttribute('src')).toBe(`${RAW}/sol/sunrise/HEAD/shot.png`);
    expect(shot.getAttribute('alt')).toBe('Screenshot of the theme Sunrise');
    expect(shot.getAttribute('loading')).toBe('lazy');
    // Opening the browser fetched the list only.
    expect(test.api.requested).toHaveLength(1);

    (el.querySelector('.community-item[data-key="Sunrise"]') as HTMLElement).click();
    await tick(10);
    button(el, 'Install and use').click();
    await tick(30);
    expect(test.app.customCss.theme).toBe('Sunrise');
    expect(test.app.customCss.styleEl.textContent).toBe('body { --sunrise: 1; }');
    expect((button(el, 'In use') as HTMLButtonElement).disabled).toBe(true);
    // No request left the two public origins: in particular no download counter was posted.
    expect(test.api.requested.every((url: string) => url.startsWith(RAW) || url.startsWith(GH))).toBe(true);

    button(el, 'Uninstall').click();
    (Modal.openModals.at(-1)!.modalEl.querySelector('button.mod-warning') as HTMLElement).click();
    await tick(30);
    expect(test.app.customCss.theme).toBe('');
    expect(test.app.customCss.isThemeInstalled('Sunrise')).toBe(false);
  });
});

describe('About tab', () => {
  it('shows version, API version, server address and vault', async () => {
    const { el } = await open('about');
    await tick();
    const value = (name: string): string => row(el, name).querySelector('.setting-item-display-value')?.textContent ?? '';
    expect(value('Version')).toBe('test');
    expect(value('Plugin API version')).toBe('1.15.1');
    expect(value('Server address')).toBe(window.location.origin);
    expect(value('Vault ID')).toBe('feedfacefeedface');
    expect(el.textContent).toContain('Test vault');
    expect(button(el, 'Reload')).toBeDefined();
  });
});

describe('appearance tab helpers', () => {
  it('turns a computed colour into the hex form a colour input takes', () => {
    expect(rgbToHex('rgb(246, 148, 49)')).toBe('#f69431');
    expect(rgbToHex('rgba(0, 0, 0, 0.5)')).toBe('#000000');
    expect(rgbToHex('rgb(255 255 255)')).toBe('#ffffff');
    expect(rgbToHex('hsl(30, 92%, 58%)')).toBe('');
    expect(rgbToHex('')).toBe('');
  });
});
