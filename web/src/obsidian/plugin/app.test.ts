import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ui/modal', () => import('./testing/fake-ui'));
vi.mock('../ui/setting', () => import('./testing/fake-ui'));
vi.mock('../ui/notice', () => import('./testing/fake-ui'));
vi.mock('../markdown/renderer', () => import('./testing/fake-ui'));

import type { InternalPluginDefinition } from '../internal';
import { hexToHsl, inkReadsBetterOn, isValidConfigDir, resolveConfigDir } from './app';
import { registerBuiltins } from './builtins';
import { Plugin } from './plugin';
import { buildObsidianUrl, parseObsidianUrl, parsePageUrlAction } from './protocol';
import { Modal, Notice } from './testing/fake-ui';
import { createTestApp, pluginFiles, pluginSource, TEST_APP_ID, tick } from './testing/harness';

/* eslint-disable @typescript-eslint/no-explicit-any */
beforeEach(() => {
  (window as any).pluginLog = [];
  Notice.reset();
  Modal.openModals = [];
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('App construction (seams §2.1, plugin-loader §4.1 step 1)', () => {
  it('builds the first group in the constructor and leaves the second group for boot', async () => {
    const { app } = await createTestApp({ construct: true });
    for (const name of ['embedRegistry', 'viewRegistry', 'api', 'events', 'scope', 'keymap', 'commands', 'hotkeyManager', 'dragManager', 'dom', 'customCss', 'renderContext', 'secretStorage', 'cli', 'vault']) {
      expect(app[name], name).toBeDefined();
    }
    for (const name of ['workspace', 'fileManager', 'statusBar', 'metadataCache', 'metadataTypeManager', 'foldManager', 'internalPlugins', 'plugins', 'setting', 'mobileToolbar', 'mobileNavbar']) {
      expect(app[name], name).toBeUndefined();
    }
    expect(app).toMatchObject({ appId: TEST_APP_ID, title: 'Test vault', isMobile: true, lastEvent: null, shareReceiver: null, nextFrameEvents: [], nextFrameTimer: null });
    expect(app.keymap.rootScope).toBe(app.scope);
    // The hotkey manager's catch-all is the root scope's only handler.
    expect(app.scope.keys).toMatchObject([{ modifiers: null, key: null }]);
    expect(document.body.classList.contains('obsidian-app')).toBe(true);
    // The shell exists but is not in the page yet.
    expect(app.dom.appContainerEl.isConnected).toBe(false);
    expect(app.dom.appContainerEl.className).toBe('app-container');
    expect(app.dom.horizontalMainContainerEl.parentElement).toBe(app.dom.appContainerEl);
    expect(app.dom.workspaceEl.parentElement).toBe(app.dom.horizontalMainContainerEl);
    expect(app.dom.statusBarEl.previousElementSibling).toBe(app.dom.horizontalMainContainerEl);
    expect(app.dom.statusBarEl.className).toBe('status-bar');
  });
});

describe('boot order (seams §2.1, §2.3)', () => {
  it('runs the phases in the written order', async () => {
    const order: string[] = [];
    const progress: string[] = [];
    const registrar = (owner: string) => (app: any) => {
      order.push(`builtins:${owner}`);
      // Phase 3.8 invariants: managers exist, config and hotkeys are loaded, no plugin of any kind is.
      expect(app.metadataTypeManager.loaded).toBe(true);
      expect(Object.keys(app.internalPlugins.plugins)).toEqual([]);
      expect(Object.keys(app.plugins.manifests)).toEqual([]);
      expect(app.dom.appContainerEl.isConnected).toBe(true);
      expect(app.vault.getFiles()).toEqual([]);
    };
    const core: InternalPluginDefinition = {
      id: 'outline',
      name: 'Outline',
      defaultOn: true,
      create: (app, manifest) =>
        new (class extends Plugin {
          onload(): void {
            order.push('core:onload');
            this.app.workspace.onLayoutReady(() => order.push('core:layout-ready'));
          }
        })(app, manifest),
    };
    const source = pluginSource(`window.bootOrder.push('community:onload'); this.app.workspace.onLayoutReady(() => window.bootOrder.push('community:layout-ready'));`);
    (window as any).bootOrder = order;
    const { app } = await createTestApp({
      construct: true,
      progress,
      corePlugins: [core],
      builtins: { plugin: registrar('plugin'), editor: registrar('editor'), ui: registrar('ui'), markdown: registrar('markdown'), workspace: registrar('workspace') },
      files: { ...pluginFiles('community', source), '.obsidian/community-plugins.json': '["community"]' },
      tree: [{ path: 'A.md', type: 'file', ctime: 1, mtime: 1, size: 1 }],
    });
    app.vault.on('create', () => order.push(`vault:create ready=${app.workspace.layoutReady}`));
    await app.boot();
    const workspace = app.workspace;
    workspace.on('layout-ready', () => order.push('never: registered too late'));
    await workspace.layoutReadyCallbacksDone;
    expect(order).toEqual([
      'builtins:ui',
      'builtins:workspace',
      'builtins:markdown',
      'builtins:editor',
      'builtins:plugin',
      'core:onload',
      'community:onload',
      'vault:create ready=false',
      'core:layout-ready',
      'community:layout-ready',
    ]);
    expect(progress).toEqual(['config', 'core-plugins', 'plugins', 'vault', 'metadata', 'layout', 'ready']);
    expect(app.booted).toBe(true);
    expect(app.metadataCache.initialized).toBe(true);
    // The callbacks were queued with the id of the plugin that was loading.
    expect(workspace.onLayoutReadyCallbacks).toBeNull();
  });

  it('mounts the shell with no-transition and removes it 500 ms after the layout is ready', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { app } = await createTestApp();
    expect(app.dom.appContainerEl.parentElement).toBe(document.body);
    expect(app.dom.appContainerEl.classList.contains('no-transition')).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(app.dom.appContainerEl.classList.contains('no-transition')).toBe(false);
  });

  it('loads stored secrets before any plugin runs and keeps them readable synchronously', async () => {
    const test = await createTestApp({ construct: true });
    test.api.secretStore = { 'openai-key': 'sk-test' };
    await test.app.boot();
    const storage = test.app.secretStorage;
    expect(storage.getSecret('openai-key')).toBe('sk-test');
    expect(storage.getSecret('missing')).toBeNull();
    storage.setSecret('other-key', 'value');
    expect(storage.listSecrets()).toEqual(['openai-key', 'other-key']);
    await tick();
    expect(test.api.secretStore['other-key']).toBe('value');
    expect(() => storage.setSecret('Not Valid', 'x')).toThrow('Invalid secret ID');
    storage.deleteSecret('other-key');
    await tick();
    expect(test.api.secretStore['other-key']).toBeUndefined();
  });

  it('applies a per-device config folder override before the config is read', async () => {
    const test = await createTestApp({ construct: true, files: { '.custom/app.json': '{"tabSize":8}', '.obsidian/app.json': '{"tabSize":2}' } });
    localStorage.setItem(`${TEST_APP_ID}-config`, JSON.stringify('.custom'));
    await test.app.boot();
    expect(test.app.vault.configDir).toBe('.custom');
    expect(test.app.vault.getConfig('tabSize')).toBe(8);
    expect(test.app.plugins.getPluginFolder()).toBe('.custom/plugins');
    expect(resolveConfigDir(TEST_APP_ID)).toBe('.custom');
    for (const bad of ['plain', '.', '..', '.a/b', '.a:b']) expect(isValidConfigDir(bad)).toBe(false);
  });
});

describe('opening behaviour and URL actions (vault-format §5.7)', () => {
  it('opens the configured file', async () => {
    const { workspace } = await createTestApp({ files: { '.obsidian/app.json': JSON.stringify({ openBehavior: 'file:Notes/Start.md' }) } });
    expect(workspace.openedLinks).toEqual(['Notes/Start.md']);
  });

  it('dispatches an action carried by the page URL once and cleans the address', async () => {
    window.history.replaceState(null, '', '/?action=open&file=Some%20Note&paneType=tab#Heading');
    const { workspace } = await createTestApp();
    expect(workspace.protocolHandler.dispatched).toEqual([{ action: 'open', file: 'Some Note', paneType: 'tab', hash: 'Heading' }]);
    expect(window.location.search).toBe('');
  });

  it('routes clicks on obsidian:// links to the same table', async () => {
    const { workspace } = await createTestApp();
    const link = document.body.createEl('a', { text: 'go', href: 'obsidian://open?vault=Test&file=Folder%2FNote' });
    const evt = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(evt);
    expect(evt.defaultPrevented).toBe(true);
    expect(workspace.protocolHandler.dispatched).toEqual([{ action: 'open', vault: 'Test', file: 'Folder/Note' }]);
  });

  it('parses the URL forms', () => {
    expect(parseObsidianUrl('obsidian://new?name=A%20B&content=x%26y&silent')).toEqual({ action: 'new', name: 'A B', content: 'x&y', silent: 'true' });
    expect(parseObsidianUrl('obsidian://vault/My%20Vault/Folder/Note')).toEqual({ action: 'open', vault: 'My Vault', file: 'Folder/Note' });
    expect(parseObsidianUrl('obsidian:///Users/x/vault/Note.md')).toEqual({ action: 'open', path: '/Users/x/vault/Note.md' });
    expect(parseObsidianUrl('obsidian://show-plugin?id=dataview')).toEqual({ action: 'show-plugin', id: 'dataview' });
    expect(parseObsidianUrl('https://example.com')).toBeNull();
    expect(parsePageUrlAction('?file=x')).toBeNull();
    expect(buildObsidianUrl('My Vault', 'Folder/Note.md')).toBe('obsidian://open?vault=My%20Vault&file=Folder%2FNote');
  });
});

describe('appearance (globals-and-dom §12.2)', () => {
  it('puts the default config classes and properties on body', async () => {
    await createTestApp();
    const body = document.body;
    for (const cls of ['obsidian-app', 'show-inline-title', 'is-floating-nav', 'auto-full-screen', 'show-ribbon', 'show-view-header']) {
      expect(body.classList.contains(cls), cls).toBe(true);
    }
    expect([body.classList.contains('theme-dark'), body.classList.contains('theme-light')].filter(Boolean)).toHaveLength(1);
    expect(body.style.getPropertyValue('--font-text-size')).toBe('16px');
    expect(body.style.getPropertyValue('--indent-size')).toBe('4');
    for (const property of ['--accent-h', '--font-interface-override', '--font-text-override', '--font-monospace-override']) {
      expect(body.style.getPropertyValue(property)).toBe('');
    }
  });

  it('applies the stored appearance and keeps it live on config-changed', async () => {
    const { app, vault, workspace } = await createTestApp({
      files: {
        '.obsidian/appearance.json': JSON.stringify({ theme: 'obsidian', accentColor: '#ff8800', textFontFamily: 'Inter', showRibbon: false }),
        '.obsidian/app.json': JSON.stringify({ tabSize: 2, showInlineTitle: false }),
      },
    });
    const body = document.body;
    expect(body.classList.contains('theme-dark')).toBe(true);
    expect([app.isDarkMode(), app.getTheme()]).toEqual([true, 'obsidian']);
    expect([body.style.getPropertyValue('--accent-h'), body.style.getPropertyValue('--accent-s'), body.style.getPropertyValue('--accent-l')]).toEqual(['32', '100%', '50%']);
    expect(body.style.getPropertyValue('--font-text-override')).toBe('Inter');
    expect(body.style.getPropertyValue('--indent-size')).toBe('2');
    expect([body.classList.contains('show-ribbon'), body.classList.contains('show-inline-title')]).toEqual([false, false]);

    workspace.log.length = 0;
    vault.setConfig('theme', 'moonstone');
    expect([body.classList.contains('theme-dark'), body.classList.contains('theme-light')]).toEqual([false, true]);
    expect(workspace.log).toEqual(['css-change']);
    // Any value that is not `obsidian` or `system` is light; no class change, no event.
    vault.setConfig('theme', 'something-else');
    expect(workspace.log).toEqual(['css-change']);

    vault.setConfig('showRibbon', true);
    vault.setConfig('tabSize', 8);
    vault.setConfig('accentColor', '');
    vault.setConfig('monospaceFontFamily', 'Fira Code');
    expect(body.classList.contains('show-ribbon')).toBe(true);
    expect(body.style.getPropertyValue('--indent-size')).toBe('8');
    expect(body.style.getPropertyValue('--accent-h')).toBe('');
    expect(body.style.getPropertyValue('--font-monospace-override')).toBe('Fira Code');
  });

  it('picks the text colour for the accent by contrast', async () => {
    // The stylesheet's default text on the accent is dark ink (its own accent is a light amber).
    expect(inkReadsBetterOn(hexToHsl('#f69431')!, false)).toBe(true);
    expect(inkReadsBetterOn(hexToHsl('#ffcc00')!, true)).toBe(true);
    // A deep accent needs white text; the light scheme fills darker still.
    expect(inkReadsBetterOn(hexToHsl('#7c3aed')!, false)).toBe(false);
    expect(inkReadsBetterOn(hexToHsl('#336699')!, true)).toBe(false);

    const { app, vault } = await createTestApp({ files: { '.obsidian/appearance.json': JSON.stringify({ theme: 'obsidian', accentColor: '#7c3aed' }) } });
    await app.boot();
    expect(document.body.style.getPropertyValue('--text-on-accent')).toBe('#ffffff');
    vault.setConfig('accentColor', '#ffcc00');
    expect(document.body.style.getPropertyValue('--text-on-accent')).toBe('');
    vault.setConfig('accentColor', '');
    expect(document.body.style.getPropertyValue('--text-on-accent')).toBe('');
  });

  it('never strips classes it does not know', async () => {
    const { app, vault } = await createTestApp();
    document.body.classList.add('css-settings-manager', 'minimal-focus-mode');
    app.changeTheme('obsidian');
    vault.setConfig('showRibbon', false);
    expect(document.body.classList.contains('css-settings-manager')).toBe(true);
    expect(document.body.classList.contains('minimal-focus-mode')).toBe(true);
  });

  it('changes theme and accent through the app methods', async () => {
    const { app, vault } = await createTestApp();
    app.changeTheme('obsidian');
    expect(vault.config.theme).toBe('obsidian');
    expect(app.isDarkMode()).toBe(true);
    app.setAccentColor('#336699');
    expect(vault.config.accentColor).toBe('#336699');
    expect(app.getAccentColor()).toBe('#336699');
    expect(document.body.style.getPropertyValue('--accent-h')).toBe('210');
    expect(hexToHsl('#fff')).toEqual({ h: 0, s: 0, l: 100 });
    expect(hexToHsl('not a colour')).toBeNull();
  });

  it('keeps the base font size per device, seeded from the config and clamped', async () => {
    const { app } = await createTestApp({ files: { '.obsidian/appearance.json': JSON.stringify({ baseFontSize: 18 }) } });
    expect(app.getBaseFontSize()).toBe(18);
    expect(localStorage.getItem(`${TEST_APP_ID}-base-font-size`)).toBe('18');
    expect(document.body.style.getPropertyValue('--font-text-size')).toBe('18px');
    app.setBaseFontSize(99);
    expect(app.getBaseFontSize()).toBe(30);
    expect(document.body.style.getPropertyValue('--font-text-size')).toBe('30px');
    app.setBaseFontSize(3);
    expect(app.getBaseFontSize()).toBe(10);
  });

  it('tracks window focus on body', async () => {
    await createTestApp();
    window.dispatchEvent(new Event('blur'));
    expect(document.body.classList.contains('is-focused')).toBe(document.hasFocus());
  });
});

describe('per-device storage and small helpers (plugin-loader §6.9)', () => {
  it('namespaces localStorage by app id, JSON-encodes, and removes on a falsy value', async () => {
    const { app } = await createTestApp();
    app.saveLocalStorage('thing', { a: 1 });
    expect(localStorage.getItem(`${TEST_APP_ID}-thing`)).toBe('{"a":1}');
    expect(app.loadLocalStorage('thing')).toEqual({ a: 1 });
    for (const falsy of [0, false, '', null, undefined]) {
      app.saveLocalStorage('thing', 'present');
      app.saveLocalStorage('thing', falsy);
      expect(localStorage.getItem(`${TEST_APP_ID}-thing`)).toBeNull();
    }
    expect(app.loadLocalStorage('thing')).toBeNull();
    localStorage.setItem(`${TEST_APP_ID}-broken`, '{nope');
    expect(app.loadLocalStorage('broken')).toBeNull();
  });

  it('answers the remaining observed members', async () => {
    const { app, vault } = await createTestApp();
    expect(app.getObsidianUrl({ path: 'Folder/My Note.md' })).toBe('obsidian://open?vault=Test%20vault&file=Folder%2FMy%20Note');
    expect(app.isVimEnabled()).toBe(false);
    vault.setConfig('vimMode', true);
    expect(app.isVimEnabled()).toBe(true);
    expect(app.emulateMobile(true)).toBeUndefined();
    expect(app.showInFolder('x')).toBeUndefined();
    expect(app.openHelp()).toBeUndefined();
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    app.openWithDefaultApp('Folder/file.pdf');
    expect(open).toHaveBeenCalledWith('/api/fs/file?path=Folder%2Ffile.pdf', '_blank', 'noopener');
    const ran: number[] = [];
    app.nextFrame(() => ran.push(1));
    app.nextFrame(() => ran.push(2));
    expect(app.nextFrameEvents).toHaveLength(2);
    await tick(50);
    expect(ran).toEqual([1, 2]);
    expect(app.nextFrameTimer).toBeNull();
  });
});

describe('built-ins of plugin/ (seams §2.4)', () => {
  it('registers the app and theme commands, the settings tabs and the two protocol actions', async () => {
    const { app, workspace } = await createTestApp({ builtins: { plugin: registerBuiltins } });
    expect(Object.keys(app.commands.commands)).toEqual(
      expect.arrayContaining(['app:open-settings', 'app:open-help', 'app:reload', 'app:toggle-left-sidebar', 'app:toggle-right-sidebar', 'theme:toggle-light-dark', 'theme:use-dark', 'theme:use-light']),
    );
    expect(app.setting.settingTabs.map((tab: any) => tab.id)).toEqual(['editor', 'file', 'appearance', 'hotkeys', 'plugins', 'community-plugins', 'about']);
    expect(app.setting.pluginTabs).toEqual([]);
    expect([...workspace.protocolHandler.handlers.keys()]).toEqual(['show-plugin', 'show-theme']);

    app.commands.executeCommandById('theme:use-dark');
    expect(app.isDarkMode()).toBe(true);
    app.commands.executeCommandById('theme:toggle-light-dark');
    expect(app.isDarkMode()).toBe(false);

    // The sidebars exist once the layout is loaded; the commands toggle them through the public API.
    expect(workspace.leftSplit.collapsed).toBe(true);
    app.commands.executeCommandById('app:toggle-left-sidebar');
    expect(workspace.leftSplit.collapsed).toBe(false);

    app.commands.executeCommandById('app:open-settings');
    expect(app.setting.isOpen).toBe(true);
    app.setting.close();
  });

  it('show-plugin leads to the community plugins tab while plugins are off', async () => {
    const { app, workspace } = await createTestApp({ builtins: { plugin: registerBuiltins }, pluginsAllowed: false });
    workspace.protocolHandler.dispatch({ action: 'show-plugin', id: 'dataview' });
    expect(app.setting.isOpen).toBe(true);
    expect(app.setting.activeTab.id).toBe('community-plugins');
    expect(Notice.messages.some((message) => message.includes('dataview'))).toBe(true);
    app.setting.close();
  });
});
