// The parts around the tree: view registry, ribbon, protocol handler, status bar, drag manager, the
// phone chrome, the built-in commands and protocol actions, the media views and the layout helpers.
import type * as O from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Platform } from '../base/platform';
import { newAction, openAction, registerBuiltins } from './builtins';
import { defaultLayout, importDesktopLayout, isLayoutData, RecentFileTracker } from './layout';
import type { WorkspaceLeaf } from './leaf';
import type { MobileNavbar, MobileTabSwitcher } from './mobile';
import { parseProtocolUrl, ProtocolHandler } from './protocol-handler';
import { WorkspaceRibbon } from './ribbon';
import { t } from './strings';
import { bootLayout, createFakeApp, NoteView, registerNoteView, sleep, type FakeApp } from './testing';
import { FakeMenu, FakeNotice } from './testing-ui';
import { ViewRegistry } from './view-registry';
import { ItemView } from './views';

vi.mock('../ui/menu', async () => {
  const ui = await import('./testing-ui');
  return { Menu: ui.FakeMenu, MenuItem: ui.FakeMenuItem, MenuSeparator: class {} };
});
vi.mock('../ui/notice', async () => {
  const ui = await import('./testing-ui');
  return { Notice: ui.FakeNotice };
});

const FILES = { 'Welcome.md': 'hello', 'Notes/Other.md': '---\na: 1\n---\nother', 'Attachments/pic.png': '', 'Attachments/song.mp3': '', 'Attachments/clip.mp4': '' };

async function boot(): Promise<FakeApp> {
  const fake = createFakeApp({ files: FILES });
  registerBuiltins(fake.app);
  registerNoteView(fake.app);
  await bootLayout(fake);
  return fake;
}

function run(fake: FakeApp, id: string): boolean {
  const command = fake.app.commands.findCommand(id);
  if (!command?.checkCallback?.(true)) return false;
  command.checkCallback(false);
  return true;
}

beforeEach(() => {
  FakeMenu.shown = [];
  FakeNotice.messages = [];
});

afterEach(() => {
  Platform.isPhone = false;
  Platform.isTablet = true;
});

describe('ViewRegistry', () => {
  it('registers, looks up and announces view types and extensions', () => {
    const registry = new ViewRegistry();
    const events: string[] = [];
    registry.on('view-registered', (type) => events.push(`registered ${type}`));
    registry.on('view-unregistered', (type) => events.push(`unregistered ${type}`));
    registry.on('extensions-updated', () => events.push('extensions'));
    const creator = (): O.View => null as unknown as O.View;
    expect(registry.viewByType).toEqual({});
    expect(registry.typeByExtension).toEqual({});
    registry.registerView('kanban', creator);
    registry.registerExtensions(['kanban', 'board'], 'kanban');
    expect(registry.getViewCreatorByType('kanban')).toBe(creator);
    expect(registry.getViewCreatorByType('toString')).toBeUndefined();
    expect(registry.getTypeByExtension('board')).toBe('kanban');
    expect(registry.getTypeByExtension('constructor')).toBeUndefined();
    expect(registry.isExtensionRegistered('board')).toBe(true);
    expect(registry.isExtensionRegistered('md')).toBe(false);
    registry.registerViewWithExtensions(['x'], 'x-view', creator);
    registry.unregisterExtensions(['board']);
    registry.unregisterView('kanban');
    registry.unregisterView('kanban');
    expect(events).toEqual(['registered kanban', 'extensions', 'registered x-view', 'extensions', 'extensions', 'unregistered kanban']);
    expect(registry.typeByExtension).toEqual({ kanban: 'kanban', x: 'x-view' });
  });

  it('throws the observed messages on duplicates and registers nothing of a failed call', () => {
    const registry = new ViewRegistry();
    const creator = (): O.View => null as unknown as O.View;
    registry.registerView('markdown', creator);
    registry.registerExtensions(['md'], 'markdown');
    expect(() => registry.registerView('markdown', creator)).toThrow('Attempting to register an existing view type "markdown"');
    expect(() => registry.registerExtensions(['txt', 'md'], 'markdown')).toThrow('Attempting to register an existing file extension "md"');
    expect(registry.isExtensionRegistered('txt')).toBe(false);
  });
});

describe('WorkspaceRibbon', () => {
  it('keeps the entry of a removed action so order and hidden state survive a re-enable', () => {
    const ribbon = new WorkspaceRibbon(null as unknown as O.Workspace);
    const a = ribbon.addRibbonItemButton('p:A', 'lucide-star', 'A', () => undefined);
    ribbon.addRibbonItemButton('p:B', 'lucide-heart', 'B', () => undefined);
    ribbon.removeRibbonAction('p:A');
    expect(a.isConnected || a.parentElement).toBeFalsy();
    expect(ribbon.items).toEqual([
      { id: 'p:A', icon: 'lucide-star', title: 'A', hidden: false },
      expect.objectContaining({ id: 'p:B' }),
    ]);
    const again = ribbon.addRibbonItemButton('p:A', 'lucide-sun', 'A again', () => undefined);
    expect([...ribbon.ribbonItemsEl.children].map((el) => el.getAttribute('aria-label'))).toEqual(['A again', 'B']);
    expect(ribbon.items[0]?.buttonEl).toBe(again);
    ribbon.removeRibbonAction('unknown');
  });

  it('loads and serialises the hidden map in ribbon order', () => {
    const ribbon = new WorkspaceRibbon(null as unknown as O.Workspace);
    ribbon.addRibbonItemButton('p:A', 'lucide-star', 'A', () => undefined);
    ribbon.addRibbonItemButton('p:B', 'lucide-heart', 'B', () => undefined);
    ribbon.addRibbonItemButton('p:C', 'lucide-sun', 'C', () => undefined);
    ribbon.load({ hiddenItems: { 'p:C': false, 'p:A': true, 'gone:X': false } });
    expect([...ribbon.ribbonItemsEl.children].map((el) => el.getAttribute('aria-label'))).toEqual(['C', 'B']);
    expect(ribbon.serialize()).toEqual({ hiddenItems: { 'p:C': false, 'p:A': true, 'gone:X': false, 'p:B': false } });
    expect(Object.keys(ribbon.serialize().hiddenItems)).toEqual(['p:C', 'p:A', 'gone:X', 'p:B']);
    ribbon.setItemHidden('p:A', false);
    expect([...ribbon.ribbonItemsEl.children].map((el) => el.getAttribute('aria-label'))).toEqual(['C', 'A', 'B']);
    // A plugin that registers later takes the place the file kept for it.
    ribbon.addRibbonItemButton('gone:X', 'lucide-moon', 'X', () => undefined);
    expect([...ribbon.ribbonItemsEl.children].map((el) => el.getAttribute('aria-label'))).toEqual(['C', 'A', 'X', 'B']);
    ribbon.load(null);
    ribbon.load({ hiddenItems: 'nope' });
    expect(ribbon.items).toHaveLength(4);
  });

  it('hides and shows items from its own menu', () => {
    const saved = vi.fn();
    const ribbon = new WorkspaceRibbon({ requestSaveLayout: saved } as unknown as O.Workspace);
    ribbon.addRibbonItemButton('p:A', 'lucide-star', 'A', () => undefined);
    ribbon.addRibbonItemButton('p:B', 'lucide-heart', 'B', () => undefined);
    ribbon.containerEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const menu = FakeMenu.last() as FakeMenu;
    expect(menu.items.map((item) => [item.title, item.checked])).toEqual([['A', true], ['B', true]]);
    menu.click('A');
    expect(ribbon.serialize()).toEqual({ hiddenItems: { 'p:A': true, 'p:B': false } });
    expect([...ribbon.ribbonItemsEl.children].map((el) => el.getAttribute('aria-label'))).toEqual(['B']);
    expect(saved).toHaveBeenCalledTimes(1);
    ribbon.showItemMenu(new MouseEvent('contextmenu'));
    (FakeMenu.last() as FakeMenu).click('A');
    expect([...ribbon.ribbonItemsEl.children].map((el) => el.getAttribute('aria-label'))).toEqual(['A', 'B']);
  });

  it('makes buttons that the keyboard can reach', () => {
    const ribbon = new WorkspaceRibbon(null as unknown as O.Workspace);
    const clicked = vi.fn();
    const button = ribbon.makeRibbonItemButton('lucide-star', 'Star', clicked);
    expect(button.getAttribute('tabindex')).toBe('0');
    expect(button.getAttribute('role')).toBe('button');
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    button.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(clicked).toHaveBeenCalledTimes(2);
    expect(ribbon.items).toEqual([]);
    ribbon.hide();
    expect(ribbon.containerEl.style.display).toBe('none');
    ribbon.show();
    expect(ribbon.containerEl.style.display).not.toBe('none');
  });
});

describe('ProtocolHandler', () => {
  it('holds one handler per action and removes only the stored one', () => {
    const handler = new ProtocolHandler();
    const a = vi.fn();
    const b = vi.fn();
    handler.register('copilot', a);
    expect(() => handler.register('copilot', b)).toThrow('Action "copilot" is already registered as a handler.');
    handler.unregister('copilot', b);
    handler.dispatch({ action: 'copilot', x: '1' });
    expect(a).toHaveBeenCalledWith({ action: 'copilot', x: '1' });
    handler.unregister('copilot', a);
    handler.dispatch({ action: 'copilot' });
    expect(a).toHaveBeenCalledTimes(1);
    expect(FakeNotice.messages).toEqual(['Unknown action "copilot".']);
  });

  it('parses obsidian URLs and the query of the page URL', () => {
    expect(parseProtocolUrl('obsidian://open?vault=My%20vault&file=Notes%2FOther%23Head')).toEqual({ action: 'open', vault: 'My vault', file: 'Notes/Other#Head' });
    expect(parseProtocolUrl('obsidian://new?name=A+B&silent&content=x%3Dy')).toEqual({ action: 'new', name: 'A B', silent: 'true', content: 'x=y' });
    expect(parseProtocolUrl('obsidian://open?file=a#frag')).toEqual({ action: 'open', file: 'a', hash: 'frag' });
    expect(parseProtocolUrl('obsidian://vault/My%20vault/Notes/Other')).toEqual({ action: 'open', vault: 'My vault', file: 'Notes/Other' });
    expect(parseProtocolUrl('obsidian:///Users/me/vault/a.md')).toEqual({ action: 'open', path: '/Users/me/vault/a.md' });
    expect(parseProtocolUrl('https://host/?action=open&file=Welcome')).toEqual({ action: 'open', file: 'Welcome' });
    expect(parseProtocolUrl('?file=Welcome')).toBeNull();
    expect(parseProtocolUrl('obsidian://')).toBeNull();
  });
});

describe('status bar and drag manager', () => {
  it('appends empty status bar items to the element it was given', async () => {
    const { app } = await boot();
    const item = app.statusBar.registerStatusBarItem();
    expect(item.className).toBe('status-bar-item');
    expect(item.childNodes.length).toBe(0);
    expect(app.statusBar.containerEl).toBe(app.dom.statusBarEl);
    expect(app.dom.statusBarEl.lastElementChild).toBe(item);
  });

  it('remembers the draggable for the length of a drag', async () => {
    const fake = await boot();
    const { app } = fake;
    const manager = app.dragManager;
    expect(manager.draggable).toBeNull();
    const evt = new Event('dragstart', { bubbles: true }) as DragEvent;
    document.body.dispatchEvent(evt);
    const draggable = manager.dragLink(evt, 'Other#Head');
    expect(draggable).toMatchObject({ type: 'link', linktext: 'Other#Head' });
    expect(draggable.file?.path).toBe('Notes/Other.md');
    manager.onDragStart(evt, draggable);
    expect(manager.draggable).toBe(draggable);
    expect(document.body.classList.contains('is-grabbing')).toBe(true);
    document.body.dispatchEvent(new Event('dragend', { bubbles: true }));
    expect(manager.draggable).toBeNull();
    expect(document.body.classList.contains('is-grabbing')).toBe(false);
    expect(document.querySelector('.drag-ghost')).toBeNull();
  });
});

describe('commands', () => {
  it('new tab, close, next and previous tab, go to tab', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const first = workspace.activeLeaf as WorkspaceLeaf;
    expect(run(fake, 'workspace:new-tab')).toBe(true);
    const second = workspace.activeLeaf as WorkspaceLeaf;
    expect(second).not.toBe(first);
    run(fake, 'workspace:new-tab');
    const third = workspace.activeLeaf as WorkspaceLeaf;
    expect(first.parent.children).toEqual([first, second, third]);
    run(fake, 'workspace:next-tab');
    expect(workspace.activeLeaf).toBe(first);
    run(fake, 'workspace:previous-tab');
    expect(workspace.activeLeaf).toBe(third);
    run(fake, 'workspace:goto-tab-2');
    expect(workspace.activeLeaf).toBe(second);
    run(fake, 'workspace:goto-last-tab');
    expect(workspace.activeLeaf).toBe(third);
    run(fake, 'workspace:close');
    expect(third.parent).toBeNull();
    run(fake, 'workspace:toggle-pin');
    expect((workspace.activeLeaf as WorkspaceLeaf).pinned).toBe(true);
    // A pinned tab is not closed by the close command.
    expect(run(fake, 'workspace:close')).toBe(false);
    run(fake, 'workspace:close-others');
    expect(first.parent ?? second.parent).toBeTruthy();
    expect(workspace.getRootTabGroups()[0]?.children).toHaveLength(1);
  });

  it('split, focus by direction, sidebars, history, undo close', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const first = workspace.activeLeaf as WorkspaceLeaf;
    await first.openFile(fake.file('Welcome.md'));
    expect(run(fake, 'app:go-back')).toBe(false);
    await first.openFile(fake.file('Notes/Other.md'));
    expect(run(fake, 'app:go-back')).toBe(true);
    await sleep(5);
    expect((first.view as unknown as NoteView).file?.path).toBe('Welcome.md');
    expect(run(fake, 'app:go-forward')).toBe(true);
    await sleep(5);

    run(fake, 'workspace:split-vertical');
    await sleep(5);
    expect(workspace.getRootTabGroups()).toHaveLength(2);
    const copy = workspace.activeLeaf as WorkspaceLeaf;
    expect((copy.view as unknown as NoteView).file?.path).toBe('Notes/Other.md');

    run(fake, 'app:toggle-left-sidebar');
    expect(workspace.leftSplit.collapsed).toBe(true);
    run(fake, 'app:toggle-right-sidebar');
    expect(workspace.rightSplit.collapsed).toBe(false);

    expect(run(fake, 'workspace:undo-close-pane')).toBe(false);
    run(fake, 'workspace:close');
    expect(run(fake, 'workspace:undo-close-pane')).toBe(true);
    await sleep(5);
    expect((workspace.activeLeaf?.view as unknown as NoteView).file?.path).toBe('Notes/Other.md');

    Platform.isPhone = true;
    Platform.isTablet = false;
    expect(run(fake, 'workspace:split-horizontal')).toBe(false);
  });

  it('carry the reference ids and default hotkeys', async () => {
    const { app } = await boot();
    const hotkeys = (id: string): unknown => app.commands.findCommand(id)?.hotkeys;
    expect(hotkeys('workspace:close')).toEqual([{ modifiers: ['Mod'], key: 'W' }]);
    expect(hotkeys('workspace:undo-close-pane')).toEqual([{ modifiers: ['Mod', 'Shift'], key: 'T' }]);
    expect(hotkeys('workspace:next-tab')).toEqual([{ modifiers: ['Ctrl'], key: 'Tab' }]);
    expect(hotkeys('workspace:previous-tab')).toEqual([{ modifiers: ['Ctrl', 'Shift'], key: 'Tab' }]);
    expect(hotkeys('workspace:goto-tab-3')).toEqual([{ modifiers: ['Mod'], key: '3' }]);
    expect(hotkeys('workspace:goto-last-tab')).toEqual([{ modifiers: ['Mod'], key: '9' }]);
    expect(hotkeys('workspace:edit-file-title')).toEqual([{ modifiers: [], key: 'F2' }]);
    expect(hotkeys('app:go-back')).toEqual([{ modifiers: ['Mod', 'Alt'], key: 'ArrowLeft' }]);
    expect(hotkeys('app:go-forward')).toEqual([{ modifiers: ['Mod', 'Alt'], key: 'ArrowRight' }]);
    expect(app.commands.findCommand('workspace:goto-tab-3')?.name).toBe('Go to tab #3');
    for (const command of Object.values(app.commands.commands)) {
      expect(command.name, command.id).toBeTruthy();
      expect(command.icon, command.id).toBeTruthy();
    }
  });
});

describe('protocol actions', () => {
  it('open: resolves like a link, scrolls to the subpath, honours paneType, reports a missing file', async () => {
    const fake = await boot();
    const { workspace, app } = fake;
    await openAction(app, { action: 'open', file: 'Notes/Other#Head' });
    const leaf = workspace.activeLeaf as WorkspaceLeaf;
    expect((leaf.view as unknown as NoteView).file?.path).toBe('Notes/Other.md');
    expect((leaf.view as unknown as NoteView).eState).toEqual({ subpath: '#Head' });
    await openAction(app, { action: 'open', file: 'Welcome', paneType: 'tab' });
    expect(workspace.activeLeaf).not.toBe(leaf);
    await openAction(app, { action: 'open' });
    await openAction(app, { action: 'open', file: 'Nope' });
    expect(FakeNotice.messages).toEqual(['File not found: Nope']);
    // Through the handler table, the way a link click or the page URL arrives.
    app.workspace.protocolHandler.dispatch(parseProtocolUrl('obsidian://open?file=Welcome') as O.ObsidianProtocolData);
    await sleep(5);
    expect(workspace.getActiveFile()?.path).toBe('Welcome.md');
  });

  it('new: creates, deduplicates, appends, prepends below frontmatter, overwrites, stays silent', async () => {
    const fake = await boot();
    const { workspace, app } = fake;
    await newAction(app, { action: 'new', name: 'Idea', content: 'first' });
    expect(fake.disk.get('Idea.md')).toBe('first');
    expect(workspace.getActiveFile()?.path).toBe('Idea.md');
    await newAction(app, { action: 'new', name: 'Idea', content: 'second', silent: 'true' });
    expect(fake.disk.get('Idea 1.md')).toBe('second');
    expect(workspace.getActiveFile()?.path).toBe('Idea.md');
    await newAction(app, { action: 'new', file: 'Deep/Folder/Note', content: 'x', silent: 'true' });
    expect(fake.disk.get('Deep/Folder/Note.md')).toBe('x');
    await newAction(app, { action: 'new', file: 'Idea', content: 'more', append: 'true', silent: 'true' });
    expect(fake.disk.get('Idea.md')).toBe('first\nmore');
    await newAction(app, { action: 'new', file: 'Notes/Other.md', content: 'top', prepend: 'true', silent: 'true' });
    expect(fake.disk.get('Notes/Other.md')).toBe('---\na: 1\n---\ntop\nother');
    await newAction(app, { action: 'new', file: 'Idea', content: 'clean', overwrite: 'true', silent: 'true' });
    expect(fake.disk.get('Idea.md')).toBe('clean');
    await newAction(app, { action: 'new', file: '../escape', content: 'no' });
    expect(FakeNotice.messages).toEqual(['Invalid file path: ../escape']);
    expect([...fake.disk.keys()].some((path) => path.includes('escape'))).toBe(false);
    await newAction(app, { action: 'new', silent: 'true' });
    expect(fake.disk.has('Untitled.md')).toBe(true);
  });
});

describe('media views', () => {
  it('open images, audio and video by extension with the resource URL', async () => {
    const fake = await boot();
    const leaf = fake.workspace.activeLeaf as WorkspaceLeaf;
    await leaf.openFile(fake.file('Attachments/pic.png'));
    expect(leaf.view.getViewType()).toBe('image');
    const img = leaf.view.containerEl.querySelector('.view-content .image-container img');
    expect(img?.getAttribute('src')).toBe('/api/fs/file?path=Attachments%2Fpic.png');
    expect(img?.getAttribute('alt')).toBe('pic');
    expect(leaf.getViewState()).toMatchObject({ type: 'image', state: { file: 'Attachments/pic.png' } });
    await leaf.openFile(fake.file('Attachments/song.mp3'));
    expect(leaf.view.getViewType()).toBe('audio');
    expect(leaf.view.containerEl.querySelector('audio')?.hasAttribute('controls')).toBe(true);
    await leaf.openFile(fake.file('Attachments/clip.mp4'));
    expect(leaf.view.getViewType()).toBe('video');
    expect(leaf.view.containerEl.querySelector('video')?.getAttribute('src')).toContain('clip.mp4');
    expect(leaf.history.backHistory.map((entry) => entry.state.type)).toEqual(['image', 'audio']);
  });

  it('tells the user when no view takes the extension', async () => {
    const fake = await boot();
    const leaf = fake.workspace.activeLeaf as WorkspaceLeaf;
    await leaf.openFile(fake.addFile('data.xyz'));
    expect(FakeNotice.messages).toEqual(['No view can open ".xyz" files.']);
    expect(leaf.view.getViewType()).toBe('empty');
  });
});

describe('phone chrome', () => {
  it('builds the navigation bar tree and keeps the tab count and history buttons current', async () => {
    const fake = await boot();
    const { workspace, app } = fake;
    const navbar = app.mobileNavbar as MobileNavbar;
    expect([...navbar.actionsEl.children].map((el) => el.className)).toEqual([
      'mobile-navbar-action mobile-navbar-action-back',
      'mobile-navbar-action mobile-navbar-action-forward',
      'mobile-navbar-action mobile-navbar-action-quick-switcher',
      'mobile-navbar-action mobile-navbar-action-new-tab',
      'mobile-navbar-action mobile-navbar-action-tabs',
      'mobile-navbar-action mobile-navbar-action-menu has-longpress-menu tappable',
    ]);
    expect(navbar.backButtonEl.tagName).toBe('BUTTON');
    expect(navbar.quickSwitcherButtonEl.tagName).toBe('SPAN');
    for (const el of navbar.actionsEl.querySelectorAll('.clickable-icon')) expect(el.getAttribute('aria-label')).toBeTruthy();
    expect(navbar.tabsButtonEl.querySelector('svg.tab-frame')).toBeTruthy();
    expect(navbar.tabsNumberEl.className).toBe('mobile-navbar-tabs-number');
    expect(navbar.tabsNumberEl.textContent).toBe('1');
    expect(navbar.backButtonEl.getAttribute('aria-disabled')).toBe('true');

    navbar.newTabButtonEl.click();
    const leaf = workspace.activeLeaf as WorkspaceLeaf;
    await leaf.openFile(fake.file('Welcome.md'));
    await leaf.openFile(fake.file('Notes/Other.md'));
    await sleep(40);
    expect(navbar.tabsNumberEl.textContent).toBe('2');
    expect(navbar.backButtonEl.getAttribute('aria-disabled')).toBe('false');
    navbar.backButtonEl.click();
    await sleep(10);
    expect((leaf.view as unknown as NoteView).file?.path).toBe('Welcome.md');
    expect(navbar.forwardButtonEl.getAttribute('aria-disabled')).toBe('false');
  });

  it('offers the ribbon actions in the menu, where the ribbon itself is not shown', async () => {
    const fake = await boot();
    const { workspace, app } = fake;
    const ribbonAction = vi.fn();
    workspace.leftRibbon.addRibbonItemButton('probe:Record', 'lucide-mic', 'Record', ribbonAction);
    (app.mobileNavbar as MobileNavbar).menuButtonEl.click();
    const menu = FakeMenu.last() as FakeMenu;
    expect(menu.items.map((item) => item.title)).toEqual(['Record', t('sidebar.toggle-right'), t('menu.settings')]);
    menu.click('Record');
    expect(ribbonAction).toHaveBeenCalledTimes(1);
  });

  it('lists the tabs in the switcher, activates on tap and closes on Escape', async () => {
    const fake = await boot();
    const { workspace, app } = fake;
    const switcher = app.mobileTabSwitcher as MobileTabSwitcher;
    const first = workspace.activeLeaf as WorkspaceLeaf;
    await first.openFile(fake.file('Welcome.md'));
    const second = workspace.getLeaf(true);
    await second.openFile(fake.file('Notes/Other.md'), { active: false });

    (app.mobileNavbar as MobileNavbar).tabsButtonEl.click();
    expect(switcher.isOpen).toBe(true);
    expect(switcher.containerEl.parentElement).toBe(document.body);
    expect(switcher.containerEl.className).toBe('mobile-tab-switcher');
    const tabs = [...switcher.containerEl.querySelectorAll<HTMLElement>('.mobile-tab-switcher-scroll > .mobile-tab-switcher-inner-scroll > .mobile-tab-group-container > .mobile-tab')];
    expect(tabs.map((el) => el.querySelector('.mobile-tab-title')?.textContent)).toEqual(['Welcome', 'Other']);
    expect(tabs.map((el) => el.classList.contains('is-active'))).toEqual([true, false]);
    expect(tabs[0]?.querySelector('.mobile-tab-preview > .close-button')?.getAttribute('aria-label')).toBe('Close tab');
    expect(switcher.containerEl.querySelectorAll('.mobile-tab-switcher-menubar > .mobile-tab-switcher-menu-button.tappable')).toHaveLength(3);
    expect(switcher.containerEl.querySelectorAll('.mobile-tab-switcher-menubar > .mobile-tab-switcher-menu-spacer')).toHaveLength(2);

    tabs[1]?.click();
    expect(workspace.activeLeaf).toBe(second);
    expect(switcher.isOpen).toBe(false);
    expect(switcher.containerEl.isConnected).toBe(false);

    switcher.open();
    switcher.containerEl.querySelector<HTMLElement>('.mobile-tab .close-button')?.click();
    expect(first.parent).toBeNull();
    expect(switcher.containerEl.querySelectorAll('.mobile-tab')).toHaveLength(1);
    app.keymap.onKeyEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(switcher.isOpen).toBe(false);
  });
});

describe('layout helpers', () => {
  it('recognises a layout and builds the default one from the registered panes', () => {
    expect(isLayoutData({})).toBe(true);
    expect(isLayoutData({ main: { type: 'split' } })).toBe(true);
    expect(isLayoutData(null)).toBe(false);
    expect(isLayoutData([])).toBe(false);
    expect(isLayoutData({ main: [] })).toBe(false);
    const layout = defaultLayout((type) => type === 'file-explorer' || type === 'outline' || type === 'empty');
    expect(layout.main).toEqual({ type: 'split', direction: 'vertical', children: [{ type: 'tabs', children: [{ type: 'leaf', state: { type: 'empty', state: {} } }] }] });
    expect(layout.left).toEqual({ type: 'mobile-drawer', children: [{ type: 'leaf', state: { type: 'file-explorer', state: {} } }], currentTab: 0, pinned: true });
    expect(layout.right).toEqual({ type: 'mobile-drawer', children: [{ type: 'leaf', state: { type: 'outline', state: {} } }], currentTab: 0, pinned: true, collapsed: true });
  });

  it('maps a desktop sidebar onto a drawer', () => {
    const leaf = (id: string): Record<string, unknown> => ({ id, type: 'leaf', state: { type: 'x', state: {} } });
    const imported = importDesktopLayout({
      main: { type: 'split', children: [] },
      left: { id: 'L', type: 'split', width: 280, children: [{ type: 'tabs', currentTab: 1, children: [leaf('a'), leaf('b')] }, { type: 'tabs', children: [leaf('c')] }] },
      right: { type: 'split', collapsed: true, children: [{ type: 'tabs', children: [leaf('d')] }] },
      floating: { anything: true },
      active: 'a',
      lastOpenFiles: ['x.md'],
    });
    expect(imported.left).toEqual({ id: 'L', type: 'mobile-drawer', children: [leaf('a'), leaf('b'), leaf('c')], currentTab: 1, pinned: true, pinnedSize: 280 });
    expect(imported.right).toEqual({ type: 'mobile-drawer', children: [leaf('d')], currentTab: 0, pinned: true, collapsed: true });
    expect(imported.floating).toBeUndefined();
    expect(imported.active).toBe('a');
    expect(imported.lastOpenFiles).toEqual(['x.md']);
  });

  it('caps the recent files per kind and follows renames', () => {
    const tracker = new RecentFileTracker();
    for (let i = 0; i < 30; i++) tracker.add(`note-${i}.md`);
    for (let i = 0; i < 12; i++) tracker.add(`pic-${i}.png`);
    tracker.add('note-5.md');
    const files = tracker.serialize();
    expect(files[0]).toBe('note-5.md');
    expect(files.filter((path) => path.endsWith('.md'))).toHaveLength(25);
    expect(files.filter((path) => path.endsWith('.png'))).toHaveLength(10);
    tracker.load(['a/x.md', 'b.md', 3]);
    tracker.rename('a', 'z');
    tracker.rename('b.md', 'c.md');
    expect(tracker.serialize()).toEqual(['z/x.md', 'c.md']);
    tracker.remove('z');
    expect(tracker.serialize()).toEqual(['c.md']);
  });
});

describe('link menus', () => {
  it('adds open actions for a resolved link and fires file-menu; external links fire url-menu', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const seen: string[] = [];
    workspace.on('file-menu', (_menu, file, source) => seen.push(`file-menu ${file.path} ${source}`));
    workspace.on('url-menu', (_menu, url) => seen.push(`url-menu ${url}`));
    const menu = new FakeMenu();
    expect(workspace.handleLinkContextMenu(menu as unknown as O.Menu, 'Other#Head', 'Welcome.md')).toBe(true);
    expect(workspace.handleLinkContextMenu(menu as unknown as O.Menu, 'Missing', 'Welcome.md')).toBe(false);
    workspace.handleExternalLinkContextMenu(menu as unknown as O.Menu, 'https://example.com');
    expect(menu.items.map((item) => item.title)).toEqual(['Open in new tab', 'Open to the right', 'Open link in browser', 'Copy URL']);
    expect(seen).toEqual(['file-menu Notes/Other.md link-context-menu', 'url-menu https://example.com']);
    menu.click('Open in new tab');
    await sleep(10);
    expect(workspace.getActiveFile()?.path).toBe('Notes/Other.md');
  });

  it('a view that is not navigable stays put', async () => {
    class Fixed extends ItemView {
      navigation = false;
      getViewType(): string {
        return 'fixed';
      }
      getDisplayText(): string {
        return 'Fixed';
      }
    }
    const fake = await boot();
    fake.app.viewRegistry.registerView('fixed', (leaf) => new Fixed(leaf) as unknown as O.View);
    const leaf = fake.workspace.activeLeaf as WorkspaceLeaf;
    await leaf.setViewState({ type: 'fixed' });
    await fake.workspace.openLinkText('Welcome', '');
    expect(leaf.view).toBeInstanceOf(Fixed);
    expect(fake.workspace.getActiveFile()?.path).toBe('Welcome.md');
  });
});

describe('PdfView', () => {
  it('loads PDF.js on first use and lays out one page element per page', async () => {
    const loaders = await import('../base/loaders');
    const getPage = vi.fn(async (n: number) => ({
      getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
      render: () => ({ promise: Promise.resolve() }),
      n,
    }));
    const destroy = vi.fn();
    const load = vi.spyOn(loaders, 'loadPdfJs').mockResolvedValue({ getDocument: () => ({ promise: Promise.resolve({ numPages: 5, getPage, destroy }) }) });
    const observer = globalThis.IntersectionObserver;
    // Without an observer the first pages are drawn eagerly, which is the path a test can follow.
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
    try {
      const fake = await boot();
      const leaf = fake.workspace.activeLeaf as WorkspaceLeaf;
      expect(load).not.toHaveBeenCalled();
      await leaf.openFile(fake.addFile('Attachments/paper.pdf', '%PDF'));
      expect(load).toHaveBeenCalledTimes(1);
      expect(leaf.view.getViewType()).toBe('pdf');
      const pages = [...leaf.view.containerEl.querySelectorAll<HTMLElement>('.view-content > .pdf-container > .pdf-viewer > .page')];
      expect(pages.map((el) => el.dataset.pageNumber)).toEqual(['1', '2', '3', '4', '5']);
      expect(pages.map((el) => el.querySelectorAll('canvas').length)).toEqual([1, 1, 1, 0, 0]);
      expect(leaf.view.containerEl.querySelector('.pdf-loading')).toBeNull();
      // Extra state keys of the reference are carried along.
      await leaf.setViewState({ type: 'pdf', state: { file: 'Attachments/paper.pdf', page: 3 } });
      expect(leaf.getViewState().state).toEqual({ page: 3, file: 'Attachments/paper.pdf' });
      leaf.detach();
      await sleep(0);
      expect(destroy).toHaveBeenCalledTimes(1);
    } finally {
      (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = observer;
      load.mockRestore();
    }
  });
});

describe('icons', () => {
  it('every icon id the folder uses draws something', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const { getIcon } = await import('../icons/icons');
    const here = path.dirname(fileURLToPath(import.meta.url));
    const ids = new Set<string>();
    for (const name of fs.readdirSync(here)) {
      if (!name.endsWith('.ts') || name.endsWith('.test.ts') || name.startsWith('testing')) continue;
      const text = fs.readFileSync(path.join(here, name), 'utf8');
      for (const match of text.matchAll(/'(lucide-[a-z0-9-]+|sidebar-left|sidebar-right)'/g)) ids.add(match[1] as string);
    }
    expect(ids.size).toBeGreaterThan(20);
    expect([...ids].filter((id) => getIcon(id) === null)).toEqual([]);
  });
});
