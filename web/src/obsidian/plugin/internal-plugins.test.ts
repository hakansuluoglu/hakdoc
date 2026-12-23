import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ui/modal', () => import('./testing/fake-ui'));
vi.mock('../ui/setting', () => import('./testing/fake-ui'));
vi.mock('../ui/notice', () => import('./testing/fake-ui'));
vi.mock('../markdown/renderer', () => import('./testing/fake-ui'));

import type { InternalPluginDefinition } from '../internal';
import { Plugin } from './plugin';
import { PluginSettingTab } from './setting-tab';
import { createTestApp, pluginFiles, pluginSource, tick } from './testing/harness';

/* eslint-disable @typescript-eslint/no-explicit-any */
const events: string[] = [];

function definition(id: string, defaultOn: boolean, onload: (plugin: any) => unknown = () => {}): InternalPluginDefinition {
  return {
    id: id as any,
    name: `Core ${id}`,
    description: `About ${id}`,
    defaultOn,
    create: (app, manifest) =>
      new (class extends Plugin {
        async onload(): Promise<void> {
          events.push(`${id}:onload`);
          await onload(this);
        }
        onunload(): void {
          events.push(`${id}:onunload`);
        }
      })(app, manifest),
  };
}

beforeEach(() => {
  events.length = 0;
  (window as any).pluginLog = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('InternalPluginManager (plugin-loader §6.4, seams decisions 11 and 24)', () => {
  it('creates every instance at registration, with the observed fields, enabled or not', async () => {
    const { app } = await createTestApp({ corePlugins: [definition('daily-notes', true), definition('slides', false)] });
    const on = app.internalPlugins.plugins['daily-notes'];
    const off = app.internalPlugins.plugins.slides;
    expect(on.instance).toMatchObject({ id: 'daily-notes', name: 'Core daily-notes', description: 'About daily-notes', defaultOn: true, plugin: on, options: {} });
    expect(on.instance).toBeInstanceOf(Plugin);
    expect(on.instance.manifest).toEqual({ id: 'daily-notes', name: 'Core daily-notes', description: 'About daily-notes', author: '', version: '1.15.1', minAppVersion: '1.15.1' });
    expect([on.enabled, off.enabled]).toEqual([true, false]);
    expect(off.instance.options).toEqual({});
    expect([on.manager, on.app]).toEqual([app.internalPlugins, app]);
    expect(events).toEqual(['daily-notes:onload']);
    expect(app.internalPlugins.getPluginById('slides')).toBe(off);
    expect(app.internalPlugins.getPluginById('nope')).toBeNull();
    // The instance, not the wrapper, and only while enabled.
    expect(app.internalPlugins.getEnabledPluginById('daily-notes')).toBe(on.instance);
    expect(app.internalPlugins.getEnabledPluginById('slides')).toBeNull();
    expect(app.internalPlugins.getEnabledPlugins()).toEqual([on]);
  });

  it('follows core-plugins.json, falls back to defaultOn, and carries unknown ids over unchanged', async () => {
    const { app, adapter } = await createTestApp({
      corePlugins: [definition('daily-notes', true), definition('slides', false), definition('outline', true)],
      files: { '.obsidian/core-plugins.json': JSON.stringify({ 'daily-notes': false, slides: true, canvas: true, sync: false }) },
    });
    expect(events).toEqual(['slides:onload', 'outline:onload']);
    expect(app.internalPlugins.config).toEqual({ 'daily-notes': false, slides: true, canvas: true, sync: false, outline: true });
    await app.internalPlugins.saveConfig();
    expect(JSON.parse(adapter.files.get('.obsidian/core-plugins.json')!.data)).toEqual(app.internalPlugins.config);
  });

  it('reads the legacy array format', async () => {
    const { app } = await createTestApp({
      corePlugins: [definition('daily-notes', true), definition('outline', true)],
      files: { '.obsidian/core-plugins.json': JSON.stringify(['outline']) },
    });
    expect(events).toEqual(['outline:onload']);
    expect(app.internalPlugins.config['daily-notes']).toBe(false);
    expect(app.internalPlugins.config.outline).toBe(true);
  });

  it('replaces instance.options with the data file before onload runs', async () => {
    let seen: unknown;
    const { app } = await createTestApp({
      corePlugins: [definition('daily-notes', true, (plugin) => (seen = plugin.options))],
      files: { '.obsidian/daily-notes.json': JSON.stringify({ format: 'YYYY-MM-DD', folder: 'Daily' }) },
    });
    expect(seen).toEqual({ format: 'YYYY-MM-DD', folder: 'Daily' });
    expect(app.internalPlugins.plugins['daily-notes'].instance.options.folder).toBe('Daily');
  });

  it('stores a core plugin’s data in <configDir>/<id>.json through the ordinary Plugin API', async () => {
    const { app, adapter } = await createTestApp({ corePlugins: [definition('templates', true)] });
    const instance = app.internalPlugins.plugins.templates.instance;
    expect(await instance.loadData()).toBeNull();
    await instance.saveData({ folder: 'Templates' });
    expect(adapter.files.get('.obsidian/templates.json')!.data).toBe('{\n  "folder": "Templates"\n}');
    expect(await app.internalPlugins.plugins.templates.loadData()).toEqual({ folder: 'Templates' });
    await app.internalPlugins.plugins.templates.deleteData();
    expect(adapter.files.has('.obsidian/templates.json')).toBe(false);
  });

  it('runs before community plugins, which then find every enabled core plugin loaded', async () => {
    const source = pluginSource(`log.push({ core: app.internalPlugins.getEnabledPluginById('outline')?._loaded, options: app.internalPlugins.plugins['daily-notes'].instance.options });`);
    let atCoreLoad: unknown;
    await createTestApp({
      corePlugins: [definition('outline', true, (plugin) => (atCoreLoad = { plugins: Object.keys(plugin.app.plugins.plugins), enabled: plugin.app.plugins.enabledPlugins.size })), definition('daily-notes', false)],
      files: { ...pluginFiles('community', source), '.obsidian/community-plugins.json': '["community"]' },
    });
    expect(atCoreLoad).toEqual({ plugins: [], enabled: 0 });
    expect((window as any).pluginLog).toEqual([{ core: true, options: {} }]);
  });

  it('does not let a failing core plugin stop the boot', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, workspace } = await createTestApp({
      corePlugins: [definition('graph', true, () => { throw new Error('core boom'); }), definition('outline', true)],
    });
    expect(workspace.layoutReady).toBe(true);
    expect(app.internalPlugins.plugins.graph.enabled).toBe(false);
    expect(app.internalPlugins.plugins.outline.enabled).toBe(true);
    expect(events).toEqual(['graph:onload', 'graph:onunload', 'outline:onload']);
    expect(error.mock.calls[0]?.[0]).toBe('Core plugin failure: graph');
  });

  it('switches a plugin on and off, records the choice and fires change', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { app, adapter } = await createTestApp({ corePlugins: [definition('outline', true)] });
      const changes: unknown[] = [];
      app.internalPlugins.on('change', (wrapper: unknown) => changes.push(wrapper));
      await app.internalPlugins.setPluginEnabled('outline', false);
      expect(events).toEqual(['outline:onload', 'outline:onunload']);
      expect(app.internalPlugins.plugins.outline.enabled).toBe(false);
      await app.internalPlugins.setPluginEnabled('outline', true);
      expect(events.at(-1)).toBe('outline:onload');
      expect(changes).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(600);
      expect(JSON.parse(adapter.files.get('.obsidian/core-plugins.json')!.data)).toEqual({ outline: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('files a core plugin’s settings tab under the core section', async () => {
    const { app } = await createTestApp({
      corePlugins: [
        definition('daily-notes', true, (plugin) =>
          plugin.addSettingTab(
            new (class extends PluginSettingTab {
              display(): void {}
            })(plugin.app, plugin),
          ),
        ),
      ],
    });
    const tab = app.setting.pluginTabs.find((candidate: any) => candidate.id === 'daily-notes');
    expect(tab.navEl.parentElement).toBe(app.setting.corePluginTabContainer);
    expect(app.setting.settingTabs).not.toContain(tab);
  });

  it('adopts an enabled plugin’s data file when another client changed it', async () => {
    const { app, adapter } = await createTestApp({ corePlugins: [definition('daily-notes', true)] });
    adapter.externalWrite('.obsidian/daily-notes.json', JSON.stringify({ folder: 'Elsewhere' }));
    await tick(700);
    expect(app.internalPlugins.plugins['daily-notes'].instance.options).toEqual({ folder: 'Elsewhere' });
  });

  it('does not take the echo of its own save for a foreign change when the options moved on meanwhile', async () => {
    const { app, adapter } = await createTestApp({ corePlugins: [definition('daily-notes', true)] });
    const instance = app.internalPlugins.plugins['daily-notes'].instance;
    let external = 0;
    instance.onExternalSettingsChange = () => (external += 1);
    instance.options.folder = 'Dai';
    await instance.saveData(instance.options);
    // The user keeps typing before the change feed reports the save.
    instance.options.folder = 'Daily';
    await tick(700);
    expect(instance.options).toEqual({ folder: 'Daily' });
    expect(external).toBe(0);
    // A later change by another client is still adopted.
    adapter.externalWrite('.obsidian/daily-notes.json', JSON.stringify({ folder: 'Elsewhere' }), Date.now() + 1000);
    await tick(700);
    expect(instance.options).toEqual({ folder: 'Elsewhere' });
    expect(external).toBe(1);
  });
});
