import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ui/modal', () => import('./testing/fake-ui'));
vi.mock('../ui/setting', () => import('./testing/fake-ui'));
vi.mock('../ui/notice', () => import('./testing/fake-ui'));
vi.mock('../markdown/renderer', () => import('./testing/fake-ui'));

import { Plugin } from './plugin';
import { PluginSettingTab } from './setting-tab';
import { MarkdownPreviewRenderer } from './testing/fake-ui';
import { createTestApp, type TestApp } from './testing/harness';

/* eslint-disable @typescript-eslint/no-explicit-any */
class Sample extends Plugin {}
class SampleTab extends PluginSettingTab {
  display(): void {}
}

function make(app: any, id = 'sample', name = 'Sample'): Sample & Record<string, any> {
  const plugin = new Sample(app, { id, name, version: '1.0.0', minAppVersion: '1.0.0', author: '', description: '', dir: `.obsidian/plugins/${id}` } as any);
  void plugin.load();
  return plugin as any;
}

let test: TestApp;

beforeEach(async () => {
  MarkdownPreviewRenderer.reset();
  test = await createTestApp();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Plugin registration methods and their undo (plugin-loader §5.3)', () => {
  it('addCommand prefixes id and name on the caller’s own object', () => {
    const plugin = make(test.app);
    const command = { id: 'go', name: 'Go', callback() {} };
    expect(plugin.addCommand(command)).toBe(command);
    expect(command).toMatchObject({ id: 'sample:go', name: 'Sample: Go' });
    expect(test.app.commands.commands['sample:go']).toBe(command);
    plugin.addCommand({ id: 'other', name: 'Other', callback() {} });
    plugin.removeCommand('other');
    expect(test.app.commands.commands['sample:other']).toBeUndefined();
    plugin.unload();
    expect(test.app.commands.commands['sample:go']).toBeUndefined();
  });

  it('addRibbonIcon registers under "<id>:<title>" and removes the button on unload', () => {
    const plugin = make(test.app);
    const callback = vi.fn();
    const el = plugin.addRibbonIcon('dice', 'Roll', callback);
    expect(test.workspace.leftRibbon.items).toMatchObject([{ id: 'sample:Roll', icon: 'dice', title: 'Roll' }]);
    expect(el.getAttribute('aria-label')).toBe('Roll');
    el.click();
    expect(callback).toHaveBeenCalledTimes(1);
    plugin.unload();
    expect(el.isConnected).toBe(false);
    // The entry stays so order and hidden state survive a disable.
    expect(test.workspace.leftRibbon.items).toHaveLength(1);
    expect(test.workspace.leftRibbon.items[0]?.buttonEl).toBeUndefined();
  });

  it('addStatusBarItem replaces only the first character outside the class alphabet', () => {
    const plugin = make(test.app, 'My.Plug.in');
    const el = plugin.addStatusBarItem();
    expect(el.className).toBe('status-bar-item plugin-my-plug.in');
    expect(el.parentElement).toBe(test.app.dom.statusBarEl);
    plugin.unload();
    expect(el.isConnected).toBe(false);
  });

  it('addSettingTab sets settingTab, registers the tab and takes both back', () => {
    const plugin = make(test.app);
    const tab = new SampleTab(test.app, plugin) as any;
    expect(tab).toMatchObject({ id: 'sample', name: 'Sample', navEl: null, plugin });
    expect(tab.setting).toBe(test.app.setting);
    expect(tab.containerEl.className).toBe('vertical-tab-content');
    plugin.addSettingTab(tab);
    expect(plugin.settingTab).toBe(tab);
    expect(test.app.setting.pluginTabs).toContain(tab);
    plugin.unload();
    expect(plugin.settingTab).toBeNull();
    expect(test.app.setting.pluginTabs).not.toContain(tab);
  });

  it('registerView and registerExtensions throw on duplicates and unregister on unload', () => {
    const plugin = make(test.app);
    plugin.registerView('sample-view', () => ({}) as any);
    plugin.registerExtensions(['smp'], 'sample-view');
    expect(() => make(test.app, 'other').registerView('sample-view', () => ({}) as any)).toThrow('Attempting to register an existing view type "sample-view"');
    expect(() => plugin.registerExtensions(['smp'], 'x')).toThrow('Attempting to register an existing file extension "smp"');
    plugin.unload();
    expect(test.app.viewRegistry.viewByType['sample-view']).toBeUndefined();
    expect(test.app.viewRegistry.typeByExtension.smp).toBeUndefined();
    expect(test.workspace.detachedTypes).toEqual([]);
  });

  it('registerHoverLinkSource fires hover-link-sources-changed on both ends', () => {
    const plugin = make(test.app);
    test.workspace.log.length = 0;
    plugin.registerHoverLinkSource('sample', { display: 'Sample', defaultMod: true });
    expect(test.workspace.hoverLinkSources.sample).toEqual({ display: 'Sample', defaultMod: true });
    plugin.unload();
    expect(test.workspace.hoverLinkSources.sample).toBeUndefined();
    expect(test.workspace.log).toEqual(['hover-link-sources-changed', 'hover-link-sources-changed']);
  });

  it('registerMarkdownPostProcessor goes through the registry and fires post-processor-change once per end', () => {
    const plugin = make(test.app);
    test.workspace.log.length = 0;
    const processor = (): void => {};
    expect(plugin.registerMarkdownPostProcessor(processor, 7)).toBe(processor);
    expect(MarkdownPreviewRenderer.postProcessors).toEqual([processor]);
    expect((processor as any).sortOrder).toBe(7);
    expect(test.workspace.log).toEqual(['post-processor-change']);
    plugin.unload();
    expect(MarkdownPreviewRenderer.postProcessors).toEqual([]);
    expect(test.workspace.log).toEqual(['post-processor-change', 'post-processor-change']);
  });

  it('registerMarkdownCodeBlockProcessor returns the created processor and records the handler', () => {
    const plugin = make(test.app);
    test.workspace.log.length = 0;
    const handler = vi.fn();
    const processor = plugin.registerMarkdownCodeBlockProcessor('sample', handler);
    expect(MarkdownPreviewRenderer.postProcessors).toEqual([processor]);
    expect(MarkdownPreviewRenderer.codeBlockPostProcessors.sample).toBe(handler);
    expect(test.workspace.log).toEqual(['post-processor-change']);
    const el = createDiv();
    el.createEl('pre').createEl('code', { cls: 'language-sample', text: 'body\n' });
    const ctx = {};
    processor(el, ctx as any);
    expect(handler).toHaveBeenCalledWith('body', el.querySelector('.block-language-sample'), ctx);
    plugin.unload();
    expect(MarkdownPreviewRenderer.postProcessors).toEqual([]);
    expect(MarkdownPreviewRenderer.codeBlockPostProcessors.sample).toBeUndefined();
  });

  it('a taken code block language throws after the post processor was added, and unload still removes it', () => {
    const first = make(test.app, 'first');
    first.registerMarkdownCodeBlockProcessor('shared', () => {});
    const second = make(test.app, 'second');
    expect(() => second.registerMarkdownCodeBlockProcessor('shared', () => {})).toThrow('Code block postprocessor for language shared is already registered');
    expect(MarkdownPreviewRenderer.postProcessors).toHaveLength(2);
    second.unload();
    expect(MarkdownPreviewRenderer.postProcessors).toHaveLength(1);
    // The first plugin's handler is untouched.
    expect(MarkdownPreviewRenderer.codeBlockPostProcessors.shared).toBeDefined();
  });

  it('registerEditorExtension keeps the registered array’s identity and refreshes editors on both ends', () => {
    const plugin = make(test.app);
    const extension: unknown[] = [];
    const before = test.workspace.updateOptionsCalls;
    plugin.registerEditorExtension(extension as any);
    expect(test.workspace.editorExtensions).toEqual([extension]);
    expect(test.workspace.editorExtensions[0]).toBe(extension);
    plugin.unload();
    expect(test.workspace.editorExtensions).toEqual([]);
    expect(test.workspace.updateOptionsCalls).toBe(before + 2);
  });

  it('registerEditorSuggest appends after the built-in suggests', () => {
    const plugin = make(test.app);
    const suggest = {} as any;
    plugin.registerEditorSuggest(suggest);
    expect(test.workspace.editorSuggest.suggests.indexOf(suggest)).toBe(4);
    plugin.unload();
    expect(test.workspace.editorSuggest.suggests).not.toContain(suggest);
  });

  it('registerObsidianProtocolHandler throws on a taken action and unregisters only its own handler', () => {
    const plugin = make(test.app);
    const handler = vi.fn();
    plugin.registerObsidianProtocolHandler('sample', handler);
    expect(() => make(test.app, 'other').registerObsidianProtocolHandler('sample', () => {})).toThrow('Action "sample" is already registered as a handler.');
    plugin.unload();
    expect(test.workspace.protocolHandler.handlers.has('sample')).toBe(false);
  });

  it('registerCliHandler prefixes the description with the plugin name (plugin-loader §9 item 15)', () => {
    const plugin = make(test.app);
    const handler = (): string => 'ok';
    expect(() => plugin.registerCliHandler('x:y', 'd', null, handler)).not.toThrow();
    expect(test.app.cli.handlers.get('x:y')).toEqual({ handler, description: '[Sample]: d', flags: undefined });
    expect(() => plugin.registerCliHandler('x:y', 'again', null, handler)).toThrow('Command "x:y" is already registered as a handler.');
    plugin.unload();
    expect(test.app.cli.handlers.has('x:y')).toBe(false);
  });

  it('registerBasesView answers false while the bases core plugin is off', () => {
    const plugin = make(test.app);
    expect(plugin.registerBasesView('cards', {} as any)).toBe(false);
  });

  it('accepts the legacy and Bases registration calls without doing anything', () => {
    const plugin = make(test.app);
    expect(plugin.registerCodeMirror(() => {})).toBeUndefined();
    expect(plugin.registerGlobalFunc({})).toBeUndefined();
    expect(plugin.registerInstanceFunc({}, {})).toBeUndefined();
    expect(() => plugin.unload()).not.toThrow();
  });

  it('registerPropertyType lets the first plugin keep a property until it unloads', () => {
    const manager = test.app.metadataTypeManager;
    const first = make(test.app, 'first');
    const second = make(test.app, 'second');
    first.registerPropertyType('Due', 'date');
    second.registerPropertyType('due', 'text');
    expect(manager.properties.due).toEqual({ name: 'Due', widget: 'date' });
    first.unload();
    expect(manager.properties.due?.widget).toBe('text');
    second.unload();
    expect(manager.properties.due).toBeUndefined();
  });

  it('hooks do nothing by default, so `super.onload()` and friends are safe', async () => {
    const plugin = make(test.app);
    expect(plugin.onload()).toBeUndefined();
    expect(plugin.onunload()).toBeUndefined();
    expect(plugin.onUserEnable()).toBeUndefined();
    await expect(plugin.loadCSS()).resolves.toBeUndefined();
    expect(document.head.querySelectorAll('style')).toHaveLength(1);
  });

  it('loads children added during onload at once and the rest afterwards', async () => {
    const order: string[] = [];
    const { Component } = await import('../base/component');
    class Child extends Component {
      constructor(readonly label: string) {
        super();
      }
      onload(): void {
        order.push(this.label);
      }
    }
    class Parent extends Plugin {
      async onload(): Promise<void> {
        this.addChild(new Child('during'));
        await null;
        order.push('onload done');
      }
    }
    const plugin = new Parent(test.app, { id: 'parent', name: 'Parent' } as any);
    plugin.addChild(new Child('before'));
    await plugin.load();
    expect(order).toEqual(['during', 'onload done', 'before']);
    expect(plugin._loaded).toBe(true);
  });
});
