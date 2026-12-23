// The plugin as the app sees it: its definition, and what it registers when it is switched on.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../obsidian/ui/modal', () => import('../../obsidian/plugin/testing/fake-ui'));
vi.mock('../../obsidian/ui/setting', () => import('../../obsidian/plugin/testing/fake-ui'));
vi.mock('../../obsidian/ui/notice', () => import('../../obsidian/plugin/testing/fake-ui'));
vi.mock('../../obsidian/markdown/renderer', () => import('../../obsidian/plugin/testing/fake-ui'));

import { FakeWorkspace } from '../../obsidian/plugin/testing/fakes';
import { createTestApp, tick } from '../../obsidian/plugin/testing/harness';
import definition, { AgentPlugin } from './index';
import { t } from './strings';
import { configuredStatus, FakeAgentApi } from './testing';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** The definition with the transport replaced by a scripted one, so nothing reaches a server. */
function withFakeApi(api: FakeAgentApi): typeof definition {
  return {
    ...definition,
    create: (app, manifest) => {
      const plugin = definition.create(app, manifest) as AgentPlugin;
      plugin.createApi = () => api;
      return plugin;
    },
  };
}

/** Boots the app with the plugin on a workspace that records where the pane is put. */
async function boot(api: FakeAgentApi, files: Record<string, string> = {}) {
  const placed: unknown[][] = [];
  // The harness's workspace is a bare stand-in that is built during boot: give it the two calls.
  const proto = FakeWorkspace.prototype as any;
  proto.getLeavesOfType = () => [];
  proto.ensureSideLeaf = async (...args: unknown[]) => {
    placed.push(args);
    return {};
  };
  const test = await createTestApp({ corePlugins: [withFakeApi(api)], files });
  await tick();
  return { ...test, placed };
}

afterEach(() => {
  delete (FakeWorkspace.prototype as any).getLeavesOfType;
  delete (FakeWorkspace.prototype as any).ensureSideLeaf;
  vi.restoreAllMocks();
});

describe('hakdoc-agent core plugin', () => {
  it('is one of HakDoc\'s own core plugins: prefixed id, on by default', () => {
    expect(definition).toMatchObject({ id: 'hakdoc-agent', name: 'Agent', defaultOn: true });
    expect(definition.id.startsWith('hakdoc-')).toBe(true);
  });

  it('registers its view, commands and settings tab, and removes them when switched off', async () => {
    const api = new FakeAgentApi();
    const { app } = await boot(api);
    const wrapper = app.internalPlugins.plugins['hakdoc-agent'];
    expect(wrapper.enabled).toBe(true);
    expect(app.internalPlugins.config['hakdoc-agent']).toBe(true);
    expect(Object.keys(app.viewRegistry.viewByType)).toContain('hakdoc-agent');
    const ids = Object.keys(app.commands.commands).filter((id) => id.startsWith('hakdoc-agent:'));
    expect(ids.sort()).toEqual(
      ['ask-about-note', 'ask-about-selection', 'connect', 'continue-writing', 'new-chat', 'open', 'open-tab', 'rewrite-selection', 'stop', 'summarize-note', 'summarize-selection', 'toggle-write-mode', 'undo-last-turn'].map((id) => `hakdoc-agent:${id}`).sort(),
    );
    expect(app.commands.commands['hakdoc-agent:open'].name).toBe(`Agent: ${t('cmd.open')}`);
    expect(app.setting.pluginTabs.map((tab: any) => tab.id)).toContain('hakdoc-agent');
    // The status is read once the layout is ready, so the editor's menu knows whether to offer the quick actions.
    expect(api.called('status').length).toBeGreaterThan(0);

    await app.internalPlugins.setPluginEnabled('hakdoc-agent', false);
    expect(Object.keys(app.viewRegistry.viewByType)).not.toContain('hakdoc-agent');
    expect(Object.keys(app.commands.commands).filter((id) => id.startsWith('hakdoc-agent:'))).toEqual([]);
  });

  it('puts the pane in the right sidebar once, without taking the focus, and remembers that it did', async () => {
    const first = await boot(new FakeAgentApi());
    expect(first.placed).toEqual([['hakdoc-agent', 'right', { active: false, reveal: false }]]);
    expect(JSON.parse(first.adapter.files.get('.obsidian/hakdoc-agent.json')!.data)).toEqual({ placed: true });
    // An owner who closed the pane does not get it back at every start.
    const second = await boot(new FakeAgentApi(), { '.obsidian/hakdoc-agent.json': JSON.stringify({ placed: true }) });
    expect(second.placed).toEqual([]);
  });

  it('adds the quick actions to the editor menu only when the server has a model', async () => {
    const api = new FakeAgentApi();
    const { app } = await boot(api);
    const titles = (selected: boolean): string[] => {
      const items: string[] = [];
      const item: any = { setTitle: (title: string) => (items.push(title), item), setIcon: () => item, setSection: () => item, onClick: () => item };
      const menu = { addItem: (cb: (i: any) => void) => (cb(item), menu) };
      app.workspace.trigger('editor-menu', menu, { somethingSelected: () => selected }, { file: { path: 'Plan.md' } });
      return items;
    };
    expect(titles(true)).toEqual([]);
    api.statusValue = configuredStatus();
    const plugin = app.internalPlugins.plugins['hakdoc-agent'].instance as AgentPlugin;
    await plugin.store.refreshStatus();
    expect(titles(true)).toEqual([t('menu.ask-selection'), t('menu.summarize'), t('menu.rewrite'), t('menu.continue')]);
    expect(titles(false)).toEqual([t('menu.continue')]);
  });
});
