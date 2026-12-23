import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@obsidian/ui/notice', () => import('@obsidian/plugin/testing/fake-ui'));

import { Menu, TFile } from '@obsidian';
import { FakeWorkspace } from '@obsidian/plugin/testing/fakes';
import { createTestApp, resetPage, tick } from '@obsidian/plugin/testing/harness';
import definition from './index';
import { BookmarksView } from './view';

/* eslint-disable @typescript-eslint/no-explicit-any */
const STORED = {
  items: [
    { type: 'file', ctime: 1, path: 'Welcome.md' },
    { type: 'group', ctime: 2, title: 'Work', items: [{ type: 'file', ctime: 3, path: 'Projects/Roadmap.md', subpath: '#Goals' }] },
    { type: 'graph', ctime: 4, title: 'Graph', options: { showTags: true } },
  ],
};

// The stand-in workspace has no drawers to put the pane into.
(FakeWorkspace.prototype as any).getLeftLeaf = () => null;

async function start(stored: unknown = STORED): Promise<{ app: any; instance: any; adapter: any; vault: any; opened: unknown[][] }> {
  const paths = ['Welcome.md', 'Other.md', 'Meeting #3.md'];
  const test = await createTestApp({
    corePlugins: [definition],
    files: stored === null ? {} : { '.obsidian/bookmarks.json': JSON.stringify(stored) },
    tree: paths.map((path) => ({ path, type: 'file', ctime: 1, mtime: 1, size: 1 })) as any,
  });
  await test.app.workspace.layoutReadyCallbacksDone;
  // The stand-in vault hands out plain objects; the plugin tells files from folders by class.
  const files = new Map(paths.map((path) => [path, new TFile(test.app.vault, path)]));
  test.app.vault.getAbstractFileByPath = (path: string) => files.get(path) ?? null;
  // Files opened in a tab, as `[path, pane, eState]`.
  const opened: unknown[][] = [];
  test.app.workspace.getLeaf = (pane: unknown) => ({
    openFile: async (file: TFile, state?: { eState?: unknown }) => void opened.push([file.path, pane, state?.eState]),
  });
  return { app: test.app, instance: test.app.internalPlugins.plugins.bookmarks.instance, adapter: test.adapter, vault: test.vault, opened };
}

const saved = async (adapter: any): Promise<any> => JSON.parse(await adapter.read('.obsidian/bookmarks.json'));

afterEach(() => resetPage());

describe('core plugin `bookmarks`', () => {
  it('registers its view and the reference command ids', async () => {
    const { app } = await start();
    expect(app.viewRegistry.getViewCreatorByType('bookmarks')).toBeTypeOf('function');
    const ids = Object.keys(app.commands.commands).filter((id) => id.startsWith('bookmarks:'));
    expect(ids.sort()).toEqual([
      'bookmarks:bookmark-all-tabs',
      'bookmarks:bookmark-current-heading',
      'bookmarks:bookmark-current-search',
      'bookmarks:bookmark-current-section',
      'bookmarks:bookmark-current-view',
      'bookmarks:open',
      'bookmarks:unbookmark-current-view',
    ]);
    expect(app.commands.commands['bookmarks:open'].name).toBe('Bookmarks: Show bookmarks');
  });

  it('keeps `items` on the instance, as read from bookmarks.json, groups and unknown kinds included', async () => {
    const { instance } = await start();
    expect(instance.items).toEqual(STORED.items);
    expect(instance.getBookmarks()).toBe(instance.items);
    expect(instance.options.items).toBe(instance.items);
    const empty = await start(null);
    expect(empty.instance.items).toEqual([]);
  });

  it('has `items` before it is switched on', async () => {
    const instance: any = definition.create({} as any, { id: 'bookmarks', name: 'Bookmarks' } as any);
    expect(instance.items).toEqual([]);
  });

  it('adds, removes and saves in the file shape', async () => {
    const { instance, adapter } = await start();
    const items = instance.items;
    instance.addItem({ type: 'search', ctime: 10, query: 'tag:#idea' });
    instance.addItem({ type: 'url', ctime: 11, url: 'https://example.com' }, items[1]);
    await tick(10);
    expect(instance.items).toBe(items);
    const file = await saved(adapter);
    expect(file.items.map((item: any) => item.type)).toEqual(['file', 'group', 'graph', 'search']);
    expect(file.items[1].items.map((item: any) => item.type)).toEqual(['file', 'url']);
    // What this plugin does not understand is written back as it was.
    expect(file.items[2]).toEqual(STORED.items[2]);
    instance.removeItem(items[0]);
    await tick(10);
    expect((await saved(adapter)).items.map((item: any) => item.type)).toEqual(['group', 'graph', 'search']);
  });

  it('offers "Bookmark" in the menu of a file and removes the bookmark from the same place', async () => {
    const { app, instance, adapter } = await start();
    const other = app.vault.getAbstractFileByPath('Other.md');
    const titlesOf = (menu: any): string[] => menu.items.map((item: any) => item.titleEl?.textContent ?? '').filter(Boolean);
    let menu: any = new Menu();
    app.workspace.trigger('file-menu', menu, other, 'file-explorer-context-menu');
    expect(titlesOf(menu)).toEqual(['Bookmark']);
    instance.toggleFile(other);
    await tick(10);
    expect(instance.bookmarkOf(other)).toMatchObject({ type: 'file', path: 'Other.md' });
    expect((await saved(adapter)).items.at(-1)).toMatchObject({ type: 'file', path: 'Other.md' });
    expect(typeof instance.bookmarkOf(other).ctime).toBe('number');
    menu = new Menu();
    app.workspace.trigger('file-menu', menu, other, 'file-explorer-context-menu');
    expect(titlesOf(menu)).toEqual(['Remove bookmark']);
    instance.toggleFile(other);
    expect(instance.bookmarkOf(other)).toBeNull();
  });

  it('offers "Bookmark this search" to the search pane and bookmarks its query', async () => {
    const { app, instance } = await start();
    app.workspace.getLeavesOfType = (type: string) => (type === 'search' ? [{ getViewState: () => ({ type: 'search', state: { query: 'path:Projects' } }) }] : []);
    const menu: any = new Menu();
    app.workspace.trigger('search:results-menu', menu);
    expect(menu.items).toHaveLength(1);
    app.commands.executeCommandById('bookmarks:bookmark-current-search');
    expect(instance.items.at(-1)).toMatchObject({ type: 'search', query: 'path:Projects' });
    const count = instance.items.length;
    app.commands.executeCommandById('bookmarks:bookmark-current-search');
    expect(instance.items).toHaveLength(count);
  });

  it('bookmarks the heading under the cursor through the editor menu', async () => {
    const { app, instance } = await start();
    const file = app.vault.getAbstractFileByPath('Welcome.md');
    app.metadataCache.getFileCache = () => ({
      headings: [{ heading: 'Second part', level: 2, position: { start: { line: 4 }, end: { line: 4 } } }],
      blocks: { quote: { id: 'quote', position: { start: { line: 7 }, end: { line: 8 } } } },
    });
    const editorAt = (line: number): any => ({ getCursor: () => ({ line, ch: 0 }) });
    let menu: any = new Menu();
    app.workspace.trigger('editor-menu', menu, editorAt(1), { file });
    expect(menu.items).toHaveLength(0);
    menu = new Menu();
    app.workspace.trigger('editor-menu', menu, editorAt(4), { file });
    expect(menu.items[0].titleEl.textContent).toBe('Bookmark this heading');
    instance.bookmarkSubpath(file, instance.headingAtCursor(editorAt(4), file));
    expect(instance.items.at(-1)).toMatchObject({ type: 'file', path: 'Welcome.md', subpath: '#Second part' });
    menu = new Menu();
    app.workspace.trigger('editor-menu', menu, editorAt(8), { file });
    expect(menu.items[0].titleEl.textContent).toBe('Bookmark this block');
    expect(instance.blockAtCursor(editorAt(8), file)).toBe('#^quote');
  });

  it('follows renames and a change of the file made on another device', async () => {
    const { app, instance, adapter } = await start();
    const items = instance.items;
    app.vault.trigger('rename', { path: 'Start.md' }, 'Welcome.md');
    app.vault.trigger('rename', { path: 'Work' }, 'Projects');
    // Paths follow at once; the file is written once for the whole burst.
    expect(items[0].path).toBe('Start.md');
    await tick(120);
    expect(items[0].path).toBe('Start.md');
    expect(items[1].items[0].path).toBe('Work/Roadmap.md');
    expect((await saved(adapter)).items[0].path).toBe('Start.md');

    instance.options = { items: [{ type: 'folder', ctime: 50, path: 'Daily' }] };
    instance.onExternalSettingsChange();
    // The same array, new content: whoever holds it sees the change.
    expect(instance.items).toBe(items);
    expect(items).toEqual([{ type: 'folder', ctime: 50, path: 'Daily' }]);
  });

  it('writes a rename into the list as it is in the file now, not over a newer list saved elsewhere', async () => {
    const { app, instance, adapter } = await start();
    const items = instance.items;
    // Another device saved a longer list meanwhile; this tab has not heard of it yet (a reconnect
    // replays the rename before the changed settings arrive).
    const newer = { items: [...STORED.items, { type: 'file', ctime: 7, path: 'Other.md' }], extra: 'kept' };
    adapter.seed('.obsidian/bookmarks.json', JSON.stringify(newer), Date.now() + 1000);
    app.vault.trigger('rename', { path: 'Start.md' }, 'Welcome.md');
    expect(items[0].path).toBe('Start.md');
    await tick(120);
    const file = await saved(adapter);
    expect(file.extra).toBe('kept');
    expect(file.items.map((item: any) => item.path ?? item.title)).toEqual(['Start.md', 'Work', 'Graph', 'Other.md']);
    // The list on screen is the one in the file, in the same array.
    expect(instance.items).toBe(items);
    expect(items.map((item: any) => item.path ?? item.title)).toEqual(['Start.md', 'Work', 'Graph', 'Other.md']);
  });

  it('follows a rename again on the version that won a write race, and keeps a bookmark added meanwhile', async () => {
    const { app, instance, adapter } = await start();
    const path = '.obsidian/bookmarks.json';
    const raced = { items: [{ type: 'file', ctime: 8, path: 'Welcome.md' }, { type: 'folder', ctime: 9, path: 'Daily' }] };
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    // The first read loses to a write from elsewhere: the callback runs again on the newer text.
    adapter.process = async (target: string, fn: (text: string) => string, options?: object): Promise<string> => {
      fn(await adapter.read(target));
      await held;
      const next = fn(JSON.stringify(raced));
      await adapter.write(target, next, options);
      return next;
    };
    app.vault.trigger('rename', { path: 'Start.md' }, 'Welcome.md');
    await tick(120);
    instance.addItem({ type: 'search', ctime: 10, query: 'tag:#idea' });
    release();
    await tick(20);
    expect(JSON.parse(adapter.files.get(path).data).items).toEqual([
      { type: 'file', ctime: 8, path: 'Start.md' },
      { type: 'folder', ctime: 9, path: 'Daily' },
    ]);
    // A bookmark added while the rename was being written stays on screen.
    expect(instance.items.at(-1)).toMatchObject({ type: 'search', query: 'tag:#idea' });
  });

  it('opens what a bookmark points at', async () => {
    const { app, instance, opened } = await start();
    instance.openBookmark(instance.items[0]);
    instance.openBookmark(instance.items[1].items[0], 'tab');
    // A missing file is reported, not opened.
    expect(opened).toEqual([['Welcome.md', false, {}]]);
    // The file itself, not link text: a `#` in its name is not a heading, and the subpath stays apart.
    instance.openBookmark({ type: 'file', ctime: 5, path: 'Meeting #3.md' });
    instance.openBookmark({ type: 'file', ctime: 6, path: 'Welcome.md', subpath: '#Intro' }, 'tab');
    expect(opened.slice(1)).toEqual([
      ['Meeting #3.md', false, {}],
      ['Welcome.md', 'tab', { subpath: '#Intro' }],
    ]);
    expect(app.workspace.openedLinks).toEqual([]);
    const browse = vi.spyOn(window, 'open').mockImplementation(() => null);
    instance.openBookmark({ type: 'url', ctime: 1, url: 'https://example.com' });
    expect(browse).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener');
    browse.mockRestore();
    // A group folds and unfolds.
    instance.openBookmark(instance.items[1]);
    expect(instance.folded.has(instance.items[1])).toBe(true);
  });
});

describe('bookmarks pane (dom-and-css §4.4)', () => {
  async function pane(): Promise<{ view: BookmarksView; instance: any; app: any; opened: unknown[][] }> {
    const { app, instance, opened } = await start();
    const view = new BookmarksView({ app } as any, instance);
    app.workspace.getLeavesOfType = (type: string) => (type === 'bookmarks' ? [{ view }] : []);
    await (view as any).open(document.body);
    return { view, instance, app, opened };
  }

  it('draws the tree with the contract structure', async () => {
    const { view } = await pane();
    const el = view.containerEl;
    expect(el.getAttribute('data-type')).toBe('bookmarks');
    expect(Array.from(el.children, (child) => child.className)).toEqual(['nav-header', 'view-header', 'view-content node-insert-event']);
    const buttons = Array.from(el.querySelectorAll('.nav-buttons-container > .clickable-icon.nav-action-button'), (button) => button.getAttribute('aria-label'));
    expect(buttons).toEqual(['Bookmark the active tab', 'New bookmark group', 'Collapse all']);
    const rows = Array.from(view.treeEl.querySelectorAll('.tree-item'));
    expect(rows.map((row) => row.getAttribute('data-path'))).toEqual(['Welcome.md', 'Work', 'Projects/Roadmap.md#Goals', 'Graph']);
    const first = rows[0]!.firstElementChild as HTMLElement;
    expect(first.className).toBe('tree-item-self bookmark is-clickable tappable');
    expect(first.getAttribute('draggable')).toBe('true');
    expect(first.children[0]!.className).toBe('tree-item-icon');
    expect(first.children[0]!.querySelector('svg')).not.toBeNull();
    expect(first.children[1]!.className).toBe('tree-item-inner');
    expect(first.children[1]!.firstElementChild!.className).toBe('tree-item-inner-text');
    expect(first.textContent).toBe('Welcome');
    const group = rows[1]!;
    expect(group.firstElementChild!.className).toBe('tree-item-self bookmark is-clickable tappable mod-collapsible');
    expect(group.firstElementChild!.firstElementChild!.className).toBe('tree-item-icon collapse-icon');
    expect(group.children[1]!.className).toBe('tree-item-children');
    // The heading bookmark points at a note that does not exist here.
    expect(rows[2]!.firstElementChild!.classList.contains('is-unresolved')).toBe(true);
    expect((el.querySelector('.bookmarks-pane-empty') as HTMLElement).style.display).toBe('none');
  });

  it('shows the empty state when there is nothing', async () => {
    const { view, instance } = await pane();
    for (const item of [...instance.items]) instance.removeItem(item);
    expect(view.treeEl.querySelectorAll('.tree-item')).toHaveLength(0);
    expect((view.containerEl.querySelector('.pane-empty.bookmarks-pane-empty') as HTMLElement).style.display).not.toBe('none');
  });

  it('opens on click, folds groups, and reorders with Alt+arrows', async () => {
    const { view, instance, app, opened } = await pane();
    const row = (path: string): HTMLElement => view.treeEl.querySelector(`.tree-item[data-path="${path}"] > .tree-item-self`) as HTMLElement;
    row('Welcome.md').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(opened).toEqual([['Welcome.md', false, {}]]);
    row('Work').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(row('Work').getAttribute('aria-expanded')).toBe('false');
    expect(view.treeEl.querySelectorAll('.tree-item')).toHaveLength(3);
    expect(app.loadLocalStorage('bookmarks-folded')).toEqual([2]);

    const press = (target: HTMLElement, name: string, modifiers: string = ''): void => {
      target.focus();
      const evt = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
      Object.defineProperty(evt, 'target', { value: target });
      (view.scope as any).handleKey(evt, { key: name, vkey: name, modifiers });
    };
    press(row('Welcome.md'), 'ArrowDown', 'Alt');
    expect(instance.items.map((item: any) => item.type)).toEqual(['group', 'file', 'graph']);
    expect(document.activeElement).toBe(row('Welcome.md'));
    press(row('Welcome.md'), 'ArrowDown');
    expect(document.activeElement).toBe(row('Graph'));
    press(row('Graph'), 'Delete');
    await tick(5);
    expect(instance.items.map((item: any) => item.type)).toEqual(['group', 'file']);
    expect(document.activeElement).toBe(row('Welcome.md'));
  });

  it('forgets a dragged row whose drag ended after a redraw took it out of the pane', async () => {
    const { view, instance, app } = await pane();
    const manager: any = { draggable: null, dragLink: () => ({ type: 'link' }), onDragStart: (_evt: unknown, draggable: unknown) => (manager.draggable = draggable) };
    app.dragManager = manager;
    const dragEvent = (type: string): Event => new Event(type, { bubbles: true, cancelable: true });
    const source = view.treeEl.querySelector('.tree-item[data-path="Welcome.md"] > .tree-item-self') as HTMLElement;
    source.dispatchEvent(dragEvent('dragstart'));
    // A sync redraws the pane while the row is dragged; the drag ends outside the pane.
    view.refresh();
    expect(source.isConnected).toBe(false);
    source.dispatchEvent(dragEvent('dragend'));
    // Later a note is dragged in from the file tree: it is bookmarked, nothing is moved.
    manager.draggable = { type: 'file', file: app.vault.getAbstractFileByPath('Other.md') };
    view.contentEl.dispatchEvent(dragEvent('dragover'));
    view.contentEl.dispatchEvent(dragEvent('drop'));
    expect(instance.items.map((item: any) => item.path ?? item.title)).toEqual(['Welcome.md', 'Work', 'Graph', 'Other.md']);
  });

  it('marks the bookmark of the open file and offers to remove it', async () => {
    const { view, app } = await pane();
    const button = view.containerEl.querySelector('.nav-action-button') as HTMLElement;
    expect(button.getAttribute('aria-label')).toBe('Bookmark the active tab');
    app.workspace.getActiveFile = () => app.vault.getAbstractFileByPath('Welcome.md');
    app.workspace.trigger('file-open', null);
    expect(view.treeEl.querySelector('.tree-item[data-path="Welcome.md"] > .tree-item-self')!.classList.contains('is-active')).toBe(true);
    expect(button.getAttribute('aria-label')).toBe('Remove the bookmark of the active tab');
    expect(button.getAttribute('aria-pressed')).toBe('true');
  });
});
