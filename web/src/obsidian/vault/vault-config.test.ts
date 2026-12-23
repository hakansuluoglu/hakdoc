import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppInternal } from '../internal';
import { HttpAdapter } from './http-adapter';
import { FakeServer, settle } from './testing';
import { Vault } from './vault';

const APP_ID = '0123456789abcdef';
const vaults: Vault[] = [];

function connect(server: FakeServer, clientId: string = 'tab-1') {
  const { api, events } = server.client(clientId);
  const adapter = new HttpAdapter(api);
  const app = { api, events: events.asServerEvents(), appId: APP_ID } as unknown as AppInternal;
  const vault = new Vault(app, adapter, 'Test Vault');
  vaults.push(vault);
  const changed: string[] = [];
  vault.on('config-changed', (key) => changed.push(key));
  return { server, vault, adapter, socket: events, changed };
}

/** Boots the settings the way the app does: prefetch, prime, load. */
async function load(files: Record<string, string> = {}, clientId?: string, existing?: FakeServer) {
  const h = connect(existing ?? new FakeServer(files), clientId);
  h.adapter.prime(await h.adapter.api.readMany(['.obsidian/app.json', '.obsidian/appearance.json']));
  h.server.calls.length = 0;
  await h.vault.loadConfig();
  return h;
}

afterEach(() => {
  for (const vault of vaults.splice(0)) vault.dispose();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('Vault settings: loading', () => {
  it('overlays app.json on appearance.json and answers defaults for everything else', async () => {
    const h = await load({
      '.obsidian/app.json': '{"tabSize": 2, "theme": "from-app", "zzUnknownKey": [1, 2]}',
      '.obsidian/appearance.json': '{"theme": "obsidian", "accentColor": "#ff8800", "showRibbon": true}',
    });
    expect(h.vault.config).toEqual({ theme: 'from-app', accentColor: '#ff8800', showRibbon: true, tabSize: 2, zzUnknownKey: [1, 2] });
    expect(h.vault.getConfig('tabSize')).toBe(2);
    expect(h.vault.getConfig('theme')).toBe('from-app');
    expect(h.vault.getConfig('useTab')).toBe(true);
    expect(h.vault.getConfig('newFileLocation')).toBe('root');
    expect(h.vault.getConfig('userIgnoreFilters')).toBeNull();
    expect(h.vault.getConfig('trashOption')).toBe('system');
    expect(h.vault.getConfig('mobileToolbarCommands')).toHaveLength(21);
    expect(h.vault.getConfig('noSuchKey')).toBeUndefined();
    expect(h.vault.configDir).toBe('.obsidian');
    // The two files came from the prefetch: no request, no event, nothing to save.
    expect(h.server.calls).toEqual([]);
    expect(h.changed).toEqual([]);
    await h.vault.saveConfig();
    expect(h.server.calls.filter((call) => call.startsWith('write'))).toEqual([]);
  });

  it('returns arrays and objects as copies', async () => {
    const h = await load({ '.obsidian/app.json': '{"userIgnoreFilters": ["Templates/"]}', '.obsidian/appearance.json': '{"showRibbon": true}' });
    const filters = h.vault.getConfig('userIgnoreFilters')!;
    filters.push('changed by the caller');
    expect(h.vault.getConfig('userIgnoreFilters')).toEqual(['Templates/']);
    const pdf = h.vault.getConfig('pdfExportSettings')!;
    pdf.pageSize = 'A4';
    expect(h.vault.getConfig('pdfExportSettings')).toMatchObject({ pageSize: 'Letter' });
  });

  it('reads through this.config, so a proxy with another config answers from that', async () => {
    const h = await load({ '.obsidian/app.json': '{"useMarkdownLinks": false}', '.obsidian/appearance.json': '{"showRibbon": true}' });
    const override = { ...h.vault.config, useMarkdownLinks: true, rightToLeft: true };
    const proxy = new Proxy(h.vault, { get: (target, key, receiver) => (key === 'config' ? override : Reflect.get(target, key, receiver)) });
    expect(proxy.getConfig('useMarkdownLinks')).toBe(true);
    expect(proxy.getConfig('rightToLeft')).toBe(true);
    expect(proxy.getConfig('tabSize')).toBe(4);
    expect(h.vault.getConfig('useMarkdownLinks')).toBe(false);
  });

  it('writes showRibbon out on first sight: off for a brand-new vault, on otherwise', async () => {
    const fresh = await load({});
    expect(fresh.vault.config).toEqual({ showRibbon: false });
    await fresh.vault.saveConfig();
    // Exactly what the reference leaves behind after a first launch.
    expect(fresh.server.text('.obsidian/app.json')).toBe('{}');
    expect(fresh.server.text('.obsidian/appearance.json')).toBe('{\n  "showRibbon": false\n}');

    const existing = await load({ '.obsidian/hotkeys.json': '{}' });
    expect(existing.vault.config).toEqual({ showRibbon: true });
  });

  it('moves the legacy editor font key to its new name', async () => {
    const h = await load({ '.obsidian/app.json': '{"editorFontFamily": "Iosevka"}', '.obsidian/appearance.json': '{"showRibbon": true}' });
    expect(h.vault.config).toEqual({ textFontFamily: 'Iosevka', showRibbon: true });
    await h.vault.saveConfig();
    expect(JSON.parse(h.server.text('.obsidian/app.json')!)).toEqual({});
    expect(JSON.parse(h.server.text('.obsidian/appearance.json')!)).toEqual({ textFontFamily: 'Iosevka', showRibbon: true });
  });

  it('survives unparseable files and a byte-order mark', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const h = await load({ '.obsidian/app.json': '﻿{"tabSize": 8}', '.obsidian/appearance.json': '{not json' });
    expect(h.vault.getConfig('tabSize')).toBe(8);
    expect(h.vault.getConfig('theme')).toBe('system');
    // Logged, as the reference does, and treated as "no data".
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it('does not save defaults over settings it failed to read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const h = connect(new FakeServer({ '.obsidian/app.json': '{"tabSize": 8, "precious": true}', '.obsidian/appearance.json': '{}' }));
    const readText = h.adapter.api.readText.bind(h.adapter.api);
    h.adapter.api.readText = async (path: string) => {
      if (path.endsWith('app.json')) throw Object.assign(new Error('boom'), { code: 'EIO' });
      return readText(path);
    };
    await h.vault.loadConfig();
    await h.vault.saveConfig();
    await settle();
    expect(JSON.parse(h.server.text('.obsidian/app.json')!)).toEqual({ tabSize: 8, precious: true });
  });
});

describe('Vault settings: changing and saving', () => {
  it('stores a value, fires config-changed and ignores an identical value', async () => {
    const h = await load({ '.obsidian/app.json': '{}', '.obsidian/appearance.json': '{"showRibbon": true}' });
    h.vault.setConfig('tabSize', 2);
    h.vault.setConfig('tabSize', 2);
    const list = ['a'];
    h.vault.setConfig('enabledCssSnippets', list);
    list.push('b');
    // The same (mutated) array again: strictly identical, so nothing happens.
    h.vault.setConfig('enabledCssSnippets', list);
    expect(h.changed).toEqual(['tabSize', 'enabledCssSnippets']);
    h.vault.setConfig('tabSize', undefined);
    h.vault.setConfig('tabSize', undefined);
    expect(h.changed).toEqual(['tabSize', 'enabledCssSnippets', 'tabSize']);
    expect('tabSize' in h.vault.config).toBe(false);
    expect(h.vault.getConfig('tabSize')).toBe(4);
  });

  it('saves about a second after the last change, split over the two files, as two-space JSON', async () => {
    const h = await load({ '.obsidian/app.json': '{"zzUnknownKey": {"keep": true}}', '.obsidian/appearance.json': '{"showRibbon": true}' });
    h.vault.setConfig('alwaysUpdateLinks', true);
    h.vault.setConfig('accentColor', '#123456');
    h.vault.setConfig('theme', 'obsidian');
    await settle();
    expect(h.server.text('.obsidian/app.json')).toBe('{"zzUnknownKey": {"keep": true}}');
    h.vault.requestSaveConfig.run();
    await settle(6);
    expect(h.server.text('.obsidian/app.json')).toBe('{\n  "zzUnknownKey": {\n    "keep": true\n  },\n  "alwaysUpdateLinks": true\n}');
    expect(h.server.text('.obsidian/appearance.json')).toBe('{\n  "showRibbon": true,\n  "accentColor": "#123456",\n  "theme": "obsidian"\n}');
  });

  it('does not reload after its own save', async () => {
    const h = await load({ '.obsidian/app.json': '{}', '.obsidian/appearance.json': '{"showRibbon": true}' });
    h.vault.setConfig('tabSize', 2);
    await h.vault.saveConfig();
    h.server.calls.length = 0;
    h.changed.length = 0;
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(h.server.calls).toEqual([]);
    expect(h.changed).toEqual([]);
  });

  it('applies a change another device saved and announces each changed key', async () => {
    const h = await load({ '.obsidian/app.json': '{"tabSize": 2, "vimMode": true}', '.obsidian/appearance.json': '{"showRibbon": true, "theme": "obsidian"}' });
    const held = h.vault.config;
    h.server.external.write('.obsidian/app.json', '{"tabSize": 8, "spellcheck": false}');
    h.server.external.write('.obsidian/appearance.json', '{"showRibbon": true, "theme": "obsidian"}');
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(h.changed.sort()).toEqual(['spellcheck', 'tabSize', 'vimMode']);
    expect(h.vault.config).toEqual({ tabSize: 8, spellcheck: false, showRibbon: true, theme: 'obsidian' });
    // The same object, changed in place: holders of a reference see the new values.
    expect(h.vault.config).toBe(held);
  });

  it('two devices changing different settings do not overwrite each other', async () => {
    const server = new FakeServer({ '.obsidian/app.json': '{}', '.obsidian/appearance.json': '{"showRibbon": true}' });
    const phone = await load({}, 'phone', server);
    const mac = await load({}, 'mac', server);
    // Both change something before either has heard of the other's change.
    phone.vault.setConfig('tabSize', 2);
    mac.vault.setConfig('vimMode', true);
    mac.vault.setConfig('accentColor', '#abcdef');
    await phone.vault.saveConfig();
    await mac.vault.saveConfig();
    expect(JSON.parse(server.text('.obsidian/app.json')!)).toEqual({ tabSize: 2, vimMode: true });
    expect(JSON.parse(server.text('.obsidian/appearance.json')!)).toEqual({ showRibbon: true, accentColor: '#abcdef' });
    // The Mac learnt the phone's change while saving; the phone learns the Mac's from the change event.
    expect(mac.vault.getConfig('tabSize')).toBe(2);
    expect(mac.changed).toContain('tabSize');
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(phone.vault.getConfig('vimMode')).toBe(true);
    expect(phone.vault.getConfig('accentColor')).toBe('#abcdef');
    expect(phone.changed.sort()).toEqual(['accentColor', 'tabSize', 'vimMode']);
  });

  it('keeps a local change that is not saved yet when a remote change arrives', async () => {
    const h = await load({ '.obsidian/app.json': '{"tabSize": 2}', '.obsidian/appearance.json': '{"showRibbon": true}' });
    h.vault.setConfig('tabSize', 6);
    h.server.external.write('.obsidian/app.json', '{"tabSize": 8, "vimMode": true}');
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(h.vault.getConfig('tabSize')).toBe(6);
    expect(h.vault.getConfig('vimMode')).toBe(true);
    await h.vault.saveConfig();
    expect(JSON.parse(h.server.text('.obsidian/app.json')!)).toEqual({ tabSize: 6, vimMode: true });
  });

  it('keeps a setting changed offline, also across a reload, and merges it when the server is back', async () => {
    const server = new FakeServer({ '.obsidian/app.json': '{"vimMode": false}', '.obsidian/appearance.json': '{"showRibbon": true}' });
    const first = await load({}, 'tab-1', server);
    server.offline = true;
    first.vault.setConfig('tabSize', 2);
    first.vault.setConfig('vimMode', undefined);
    await first.vault.saveConfig();
    // Nothing was written blindly, and nothing sits in the write queue to overwrite others later.
    expect(first.vault.pendingWrites).toBe(0);
    first.vault.dispose();

    // Meanwhile another device changes a different setting.
    server.put('.obsidian/app.json', '{"vimMode": false, "spellcheck": false}');
    server.offline = false;
    const second = await load({}, 'tab-2', server);
    expect(second.vault.getConfig('tabSize')).toBe(2);
    expect('vimMode' in second.vault.config).toBe(false);
    await second.vault.saveConfig();
    expect(JSON.parse(server.text('.obsidian/app.json')!)).toEqual({ spellcheck: false, tabSize: 2 });
    // Saved: the next page load starts clean.
    expect(localStorage.getItem(`${APP_ID}-hakdoc-unsaved-config`)).toBeNull();
  });

  it('saves on its own once the server answers again', async () => {
    const h = await load({ '.obsidian/app.json': '{}', '.obsidian/appearance.json': '{"showRibbon": true}' });
    h.server.offline = true;
    h.vault.setConfig('tabSize', 2);
    await h.vault.saveConfig();
    expect(h.adapter.isOnline).toBe(false);
    h.server.offline = false;
    await h.adapter.probe();
    h.vault.requestSaveConfig.run();
    await settle(6);
    expect(JSON.parse(h.server.text('.obsidian/app.json')!)).toEqual({ tabSize: 2 });
  });
});

describe('Vault settings: config folder and JSON helpers', () => {
  it('uses a per-device config folder stored under the app id', async () => {
    localStorage.setItem(`${APP_ID}-config`, JSON.stringify('.obsidian-phone'));
    const h = connect(new FakeServer({ '.obsidian-phone/app.json': '{"tabSize": 3}', '.obsidian/app.json': '{"tabSize": 9}' }));
    expect(h.vault.configDir).toBe('.obsidian-phone');
    await h.vault.loadConfig();
    expect(h.vault.getConfig('tabSize')).toBe(3);
    expect(h.vault.getConfigFile('hotkeys')).toBe('.obsidian-phone/hotkeys.json');

    h.vault.setConfigDir('.other');
    expect(localStorage.getItem(`${APP_ID}-config`)).toBe('".other"');
    expect(h.vault.configDir).toBe('.other');
    // Not a dot folder, or with a forbidden character: the override is dropped.
    h.vault.setConfigDir('visible');
    expect(localStorage.getItem(`${APP_ID}-config`)).toBeNull();
    expect(h.vault.configDir).toBe('.obsidian');
    localStorage.setItem(`${APP_ID}-config`, JSON.stringify('.bad/name'));
    expect(connect(new FakeServer()).vault.configDir).toBe('.obsidian');
  });

  it('reads, writes and deletes JSON files of the config folder', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const h = await load({ '.obsidian/app.json': '{}', '.obsidian/appearance.json': '{"showRibbon": true}', '.obsidian/broken.json': '{oops' });
    expect(await h.vault.readConfigJson('hotkeys')).toBeNull();
    await h.vault.writeConfigJson('hotkeys', { 'editor:save': [{ modifiers: ['Mod'], key: 'S' }] });
    expect(h.server.text('.obsidian/hotkeys.json')).toBe('{\n  "editor:save": [\n    {\n      "modifiers": [\n        "Mod"\n      ],\n      "key": "S"\n    }\n  ]\n}');
    expect(await h.vault.readConfigJson('hotkeys')).toEqual({ 'editor:save': [{ modifiers: ['Mod'], key: 'S' }] });
    expect(await h.vault.readConfigJson('broken')).toBeNull();
    await h.vault.deleteConfigJson('hotkeys');
    await h.vault.deleteConfigJson('hotkeys');
    expect(h.server.text('.obsidian/hotkeys.json')).toBeNull();

    await h.vault.writeJson('.obsidian/plugins/p/data.json', { a: 1 }, { mtime: 1_750_000_000_000 });
    expect(h.server.mtime('.obsidian/plugins/p/data.json')).toBe(1_750_000_000_000);
    expect(await h.vault.readJson('.obsidian/plugins/p/data.json')).toEqual({ a: 1 });
    expect(await h.vault.readPluginData('.obsidian/plugins/p/data.json')).toEqual({ a: 1 });
    await h.vault.writePluginData('.obsidian/plugins/p/data.json', null);
    expect(await h.vault.readRaw('.obsidian/plugins/p/data.json')).toBe('null');
    await h.vault.writeJson('.obsidian/plugins/p/data.json', undefined);
    expect(await h.vault.readRaw('.obsidian/plugins/p/data.json')).toBe('');
    expect(await h.vault.exists('.obsidian/plugins/p/data.json')).toBe(true);
    expect(await h.vault.exists('.obsidian/plugins/q/data.json')).toBe(false);
    expect(h.vault.checkPath('Notes/ok.md')).toBe(true);
    expect(() => h.vault.checkPath('a:b')).toThrow(/cannot contain/);
  });
});

describe('Vault: available paths', () => {
  async function tree(files: Record<string, string>, config: Record<string, unknown> = {}) {
    const h = await load({ ...files, '.obsidian/app.json': JSON.stringify(config), '.obsidian/appearance.json': '{"showRibbon": true}' });
    h.vault.populate(await h.adapter.api.tree());
    return h;
  }

  it('appends a counter before the extension until the name is free, ignoring case', async () => {
    const h = await tree({ 'Home.md': '', 'home 1.md': '', 'Folder/x.md': '' });
    expect(h.vault.getAvailablePath('Home', 'md')).toBe('Home 2.md');
    expect(h.vault.getAvailablePath('Other', 'md')).toBe('Other.md');
    expect(h.vault.getAvailablePath('Folder', '')).toBe('Folder 1');
    expect(h.vault.getAvailablePath('Folder/x', 'md')).toBe('Folder/x 1.md');
  });

  const cases: Array<[setting: string, name: string, source: string | null, expected: string]> = [
    ['./assets', 'pic', 'Home.md', 'assets/pic.png'],
    ['./assets', 'photo', 'Notes/Beta.md', 'Notes/assets/photo.png'],
    ['/', 'photo', 'Notes/Beta.md', 'photo.png'],
    ['./', 'photo', 'Notes/Beta.md', 'Notes/photo.png'],
    ['.', 'photo', null, 'photo.png'],
    ['assets', 'taken', 'Notes/Beta.md', 'assets/taken 1.png'],
    ['Media/New', 'photo', 'Notes/Beta.md', 'Media/New/photo.png'],
    ['/', 'a#b|c^d[e]:f', 'Home.md', 'a b c d[e] f.png'],
  ];
  for (const [setting, name, source, expected] of cases) {
    it(`attachment folder "${setting}" for ${name} from ${source ?? 'no note'}`, async () => {
      const h = await tree({ 'Home.md': '', 'Notes/Beta.md': '', 'assets/taken.png': '' }, { attachmentFolderPath: setting });
      const sourceFile = source ? h.vault.getFileByPath(source) : null;
      expect(await h.vault.getAvailablePathForAttachments(name, 'png', sourceFile)).toBe(expected);
      const folder = expected.includes('/') ? expected.slice(0, expected.lastIndexOf('/')) : null;
      // The target folder is created as a side effect.
      if (folder) expect(h.vault.getFolderByPath(folder)).not.toBeNull();
    });
  }
});
