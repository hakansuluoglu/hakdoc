// The seven plugins of this unit on a booted app: what each registers, and that switching one off
// takes it all back. Their behaviour in a real workspace is covered by test/e2e/core-links.spec.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@obsidian/ui/modal', () => import('@obsidian/plugin/testing/fake-ui'));
vi.mock('@obsidian/ui/setting', () => import('@obsidian/plugin/testing/fake-ui'));
vi.mock('@obsidian/ui/notice', () => import('@obsidian/plugin/testing/fake-ui'));
vi.mock('@obsidian/markdown/renderer', () => import('@obsidian/plugin/testing/fake-ui'));

import { createTestApp } from '@obsidian/plugin/testing/harness';
import outgoingLink from '../outgoing-link';
import outline from '../outline';
import pagePreview from '../page-preview';
import properties from '../properties';
import tagPane from '../tag-pane';
import wordCount from '../word-count';
import backlink from './index';

const ALL = [backlink, outgoingLink, outline, pagePreview, properties, tagPane, wordCount];

afterEach(() => {
  vi.restoreAllMocks();
});

describe('core plugins of the link panes', () => {
  it('use the reference ids and are on by default', () => {
    expect(ALL.map((definition) => definition.id)).toEqual(['backlink', 'outgoing-link', 'outline', 'page-preview', 'properties', 'tag-pane', 'word-count']);
    expect(ALL.every((definition) => definition.defaultOn)).toBe(true);
    expect(ALL.every((definition) => definition.name.length > 0 && (definition.description ?? '').length > 0)).toBe(true);
  });

  it('register their views, commands, hover sources and the status bar item without a complaint', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app } = await createTestApp({ corePlugins: ALL });
    expect(error).not.toHaveBeenCalled();
    for (const definition of ALL) expect(app.internalPlugins.plugins[definition.id].enabled, definition.id).toBe(true);
    // The view types of the reference (vault-format §1.6): `tag`, not `tag-pane`.
    for (const type of ['backlink', 'outgoing-link', 'outline', 'tag', 'all-properties', 'file-properties']) {
      expect(typeof app.viewRegistry.viewByType[type], type).toBe('function');
    }
    const commands = Object.keys(app.commands.commands);
    for (const id of ['backlink:open', 'backlink:open-backlinks', 'backlink:toggle-backlinks-in-document', 'outgoing-link:open', 'outline:open', 'tag-pane:open', 'properties:open', 'properties:open-local']) {
      expect(commands, id).toContain(id);
    }
    expect(Object.keys(app.workspace.hoverLinkSources).sort()).toEqual(['backlink', 'editor', 'outgoing-link', 'preview']);
    expect(app.workspace.hoverLinkSources.preview.defaultMod).toBe(false);
    expect(app.workspace.hoverLinkSources.editor.defaultMod).toBe(true);
    expect(app.statusBar.containerEl.querySelector('.status-bar-item.plugin-word-count')).not.toBeNull();
  });

  it('take everything back when switched off', async () => {
    const { app } = await createTestApp({ corePlugins: ALL });
    for (const definition of ALL) await app.internalPlugins.setPluginEnabled(definition.id, false);
    expect(Object.keys(app.viewRegistry.viewByType).filter((type) => ['backlink', 'outgoing-link', 'outline', 'tag', 'all-properties', 'file-properties'].includes(type))).toEqual([]);
    expect(Object.keys(app.commands.commands).filter((id) => /^(backlink|outgoing-link|outline|tag-pane|properties):/.test(id))).toEqual([]);
    expect(app.workspace.hoverLinkSources).toEqual({});
    expect(app.statusBar.containerEl.querySelector('.plugin-word-count')).toBeNull();
  });

  it('reads the page preview options from its file and answers per source', async () => {
    const { app } = await createTestApp({ corePlugins: ALL, files: { '.obsidian/page-preview.json': JSON.stringify({ preview: true, editor: false }) } });
    const instance = app.internalPlugins.plugins['page-preview'].instance;
    expect(instance.requiresMod('preview')).toBe(true);
    expect(instance.requiresMod('editor')).toBe(false);
    // No choice stored: the default the source registered with; an unknown source asks for nothing.
    expect(instance.requiresMod('backlink')).toBe(true);
    expect(instance.requiresMod('some-plugin')).toBe(false);
    // The reference's own panes keep their defaults even when nothing registered them here.
    for (const source of ['search', 'tab-header', 'file-explorer', 'properties', 'bookmarks', 'outline', 'bases', 'graph']) {
      expect(instance.requiresMod(source), source).toBe(true);
    }
    app.workspace.registerHoverLinkSource('file-explorer', { display: 'Files', defaultMod: false });
    expect(instance.requiresMod('file-explorer')).toBe(false);
    app.workspace.registerHoverLinkSource('some-plugin', { display: 'Some plugin', defaultMod: true });
    expect(instance.requiresMod('some-plugin')).toBe(true);
    await instance.setRequiresMod('some-plugin', false);
    expect(instance.requiresMod('some-plugin')).toBe(false);
    expect(instance.options).toEqual({ preview: true, editor: false, 'some-plugin': false });
  });
});
