import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@obsidian/ui/notice', () => import('@obsidian/plugin/testing/fake-ui'));

import { Menu, TFile, TFolder } from '@obsidian';
import { FakeWorkspace } from '@obsidian/plugin/testing/fakes';
import { createTestApp, pluginFiles, pluginSource, resetPage } from '@obsidian/plugin/testing/harness';
import definition from './index';
import { MENU_SOURCE, showFileMenu, showFilesMenu } from './menu';

/* eslint-disable @typescript-eslint/no-explicit-any */
// The stand-in workspace has no drawers to put the pane into.
(FakeWorkspace.prototype as any).getLeftLeaf = () => null;

afterEach(() => resetPage());

describe('core plugin `file-explorer`', () => {
  it('registers its view, the reference command ids and `revealInFolder`', async () => {
    const { app } = await createTestApp({ corePlugins: [definition] });
    expect(app.viewRegistry.getViewCreatorByType('file-explorer')).toBeTypeOf('function');
    const ids = Object.keys(app.commands.commands).filter((id) => id.startsWith('file-explorer:'));
    expect(ids.sort()).toEqual([
      'file-explorer:duplicate-file',
      'file-explorer:move-file',
      'file-explorer:new-file',
      'file-explorer:new-file-in-current-tab',
      'file-explorer:new-file-in-new-pane',
      'file-explorer:new-folder',
      'file-explorer:open',
      'file-explorer:reveal-active-file',
    ]);
    expect(app.commands.commands['file-explorer:new-file'].name).toBe('Files: Create new note');
    const instance = app.internalPlugins.getPluginById('file-explorer').instance;
    expect(instance.revealInFolder).toBeTypeOf('function');
    expect(app.internalPlugins.getPluginById('file-explorer').enabled).toBe(true);
    // Commands that need an open file are not offered without one.
    expect(app.commands.commands['file-explorer:move-file'].checkCallback(true)).toBe(false);
  });

  it('gives a community plugin the menus of the tree: `file-menu` for one row, `files-menu` for a selection', async () => {
    const source = pluginSource(`
      this.registerEvent(this.app.workspace.on('file-menu', (menu, file, source, leaf) => {
        log.push(['file-menu', file.path, source, leaf === window.explorerLeaf]);
        menu.addItem((item) => item.setTitle('New board here').setSection('action-primary'));
      }));
      this.registerEvent(this.app.workspace.on('files-menu', (menu, files, source) => {
        log.push(['files-menu', files.map((file) => file.path), source]);
        menu.addItem((item) => item.setTitle('Merge these'));
      }));
    `);
    const { app } = await createTestApp({
      corePlugins: [definition],
      files: { ...pluginFiles('menu-plugin', source), '.obsidian/community-plugins.json': JSON.stringify(['menu-plugin']) },
    });
    const shown: any[] = [];
    const leaf = {};
    (window as any).explorerLeaf = leaf;
    const view: any = { app, leaf, actions: {}, showMenu: (menu: any) => shown.push(menu) };
    const folder = new TFolder(app.vault, 'Projects');
    const file = new TFile(app.vault, 'Projects/Plan.md');
    const titles = (menu: any): string[] => menu.items.map((item: any) => item.titleEl?.textContent ?? '').filter(Boolean);

    showFileMenu(view, folder, { x: 1, y: 1 });
    expect(titles(shown[0])).toContain('New board here');
    expect(titles(shown[0])).toEqual(expect.arrayContaining(['New note', 'New folder', 'Rename…', 'Delete']));
    showFilesMenu(view, [folder, file], { x: 1, y: 1 });
    expect(titles(shown[1])).toEqual(['Move 2 items to…', 'Delete 2 items', 'Merge these']);
    expect((window as any).pluginLog).toEqual([
      ['file-menu', 'Projects', MENU_SOURCE, true],
      ['files-menu', ['Projects', 'Projects/Plan.md'], MENU_SOURCE],
    ]);
    delete (window as any).pluginLog;
    delete (window as any).explorerLeaf;
  });

  it('adds "Reveal file in navigation" to the menus of a file opened elsewhere, not to its own', async () => {
    const { app } = await createTestApp({ corePlugins: [definition] });
    const file = new TFile(app.vault, 'Projects/Plan.md');
    const titles = (menu: any): string[] => menu.items.map((item: any) => item.titleEl?.textContent ?? '').filter(Boolean);
    const tabMenu: any = new Menu();
    app.workspace.trigger('file-menu', tabMenu, file, 'more-options');
    expect(titles(tabMenu)).toEqual(['Reveal file in navigation']);
    const ownMenu: any = new Menu();
    app.workspace.trigger('file-menu', ownMenu, file, MENU_SOURCE);
    expect(titles(ownMenu)).toEqual([]);
  });
});
