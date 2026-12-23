import type * as O from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import type { AppInternal } from '../internal';
import { registerBuiltins } from './builtins';
import { markdownEmbedCreator } from './markdown-embed';
import { MarkdownView } from './markdown-view';
import { createFakeApp } from './testing/fake-app';

vi.mock('./markdown-view', () => ({
  MarkdownView: class MarkdownView {
    constructor(readonly leaf: unknown) {}
  },
}));
vi.mock('./markdown-embed', () => ({ markdownEmbedCreator: () => ({}) }));

function setup() {
  const app = createFakeApp();
  const log: string[] = [];
  const creators: Record<string, O.ViewCreator> = {};
  const embeds: Record<string, unknown> = {};
  const addCommand = app.commands.addCommand.bind(app.commands);
  app.commands.addCommand = (command) => {
    if (!log.includes('commands')) log.push('commands');
    addCommand(command);
  };
  Object.assign(app, {
    viewRegistry: {
      registerView(type: string, creator: O.ViewCreator) {
        log.push(`view:${type}`);
        creators[type] = creator;
      },
      registerExtensions(extensions: string[], type: string) {
        log.push(`extensions:${extensions.join(',')}→${type}`);
      },
    },
    embedRegistry: {
      registerExtension(extension: string, creator: unknown) {
        log.push(`embed:${extension}`);
        embeds[extension] = creator;
      },
    },
  });
  registerBuiltins(app as unknown as AppInternal);
  return { app, log, creators, embeds };
}

describe('registerBuiltins', () => {
  it('registers the view type, the extension, the embed creator and the commands, once and in order', () => {
    const { app, log, creators, embeds } = setup();
    expect(log).toEqual(['view:markdown', 'extensions:md→markdown', 'embed:md', 'commands']);
    expect(embeds.md).toBe(markdownEmbedCreator);
    const leaf = { id: 'leaf' } as unknown as O.WorkspaceLeaf;
    const view = creators.markdown!(leaf);
    expect(view).toBeInstanceOf(MarkdownView);
    expect((view as unknown as { leaf: unknown }).leaf).toBe(leaf);
    const ids = Object.keys(app.commands.commands);
    expect(ids.filter((id) => id.startsWith('editor:'))).toHaveLength(97);
    expect(ids.filter((id) => !id.startsWith('editor:')).sort()).toEqual(['markdown:add-metadata-property', 'markdown:toggle-preview']);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('binds the two markdown commands to the active view', () => {
    const { app } = setup();
    const toggle = app.commands.commands['markdown:toggle-preview']!;
    const addProperty = app.commands.commands['markdown:add-metadata-property']!;
    expect(toggle.hotkeys).toEqual([{ modifiers: ['Mod'], key: 'E' }]);
    expect(addProperty.hotkeys).toEqual([{ modifiers: ['Mod'], key: ';' }]);
    expect(toggle.checkCallback!(true)).toBe(false);
    expect(addProperty.checkCallback!(true)).toBe(false);

    const calls: string[] = [];
    let showProperties = false;
    const view = {
      toggleMode: () => void calls.push('toggle'),
      canShowProperties: () => showProperties,
      metadataEditor: { addProperty: () => void calls.push('add') },
    };
    let asked: unknown;
    (app.workspace as unknown as { getActiveViewOfType(type: unknown): unknown }).getActiveViewOfType = (type: unknown) => {
      asked = type;
      return view;
    };
    expect(toggle.checkCallback!(true)).toBe(true);
    expect(calls).toEqual([]);
    toggle.checkCallback!(false);
    expect(asked).toBe(MarkdownView);
    // Properties hidden (source mode or the setting): the command is unavailable.
    expect(addProperty.checkCallback!(true)).toBe(false);
    showProperties = true;
    expect(addProperty.checkCallback!(true)).toBe(true);
    addProperty.checkCallback!(false);
    expect(calls).toEqual(['toggle', 'add']);
  });
});
