// Walks the boot call list of design/seams.md §2.1 with a stand-in `app` and asserts every row of
// §2.3 that the workspace owns at the moment it must hold: construction, the registrar, a community
// plugin's `onload`, `loadLayout`, `markLayoutReady`.
import type * as O from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConstructors, BuiltinRegistrar } from '../internal';
import { registerBuiltins } from './builtins';
import { DragManager } from './drag-manager';
import { MobileNavbar, MobileQuickActions, MobileTabSwitcher } from './mobile';
import { StatusBar } from './status-bar';
import { ViewRegistry } from './view-registry';
import { Workspace } from './workspace';
import { WorkspaceMobileDrawer, WorkspaceRoot, WorkspaceSidedock } from './items';
import { WorkspaceLeaf } from './leaf';
import { createFakeApp, NoteView, registerNoteView, sleep, type FakeApp } from './testing';
import { ItemView } from './views';

vi.mock('../ui/menu', async () => {
  const ui = await import('./testing-ui');
  return { Menu: ui.FakeMenu, MenuItem: ui.FakeMenuItem, MenuSeparator: class {} };
});
vi.mock('../ui/notice', async () => {
  const ui = await import('./testing-ui');
  return { Notice: ui.FakeNotice };
});

// Compile-time: the classes fit the constructor types that `App` and the composition module are
// written against (web/src/obsidian/internal.ts). A mismatch fails `tsc`, not a test.
export const composition: Pick<AppConstructors, 'ViewRegistry' | 'DragManager' | 'Workspace' | 'StatusBar' | 'MobileNavbar' | 'MobileTabSwitcher' | 'MobileQuickActions'> = {
  ViewRegistry,
  DragManager,
  Workspace,
  StatusBar,
  MobileNavbar,
  MobileTabSwitcher,
  MobileQuickActions,
};
export const registrar: BuiltinRegistrar = registerBuiltins;

const HEX = /^[0-9a-f]{16}$/;

class PluginView extends ItemView {
  static log: string[] = [];
  state: Record<string, unknown> = {};

  getViewType(): string {
    return 'plugin-view';
  }

  getDisplayText(): string {
    return 'Plugin view';
  }

  protected async onOpen(): Promise<void> {
    PluginView.log.push(`onOpen layoutReady=${this.app.workspace.layoutReady}`);
  }

  getState(): Record<string, unknown> {
    return this.state;
  }

  async setState(state: unknown): Promise<void> {
    this.state = state as Record<string, unknown>;
  }
}

const LAYOUT = {
  main: {
    id: 'aaaaaaaaaaaaaaa0',
    type: 'split',
    direction: 'vertical',
    children: [
      {
        id: 'aaaaaaaaaaaaaaa1',
        type: 'tabs',
        children: [
          { id: 'aaaaaaaaaaaaaaa2', type: 'leaf', state: { type: 'note', state: { file: 'Welcome.md' }, icon: 'lucide-file', title: 'Welcome' } },
          { id: 'aaaaaaaaaaaaaaa3', type: 'leaf', state: { type: 'note', state: { file: 'Other.md' }, icon: 'lucide-file', title: 'Other' } },
        ],
      },
      {
        id: 'aaaaaaaaaaaaaaa4',
        type: 'tabs',
        children: [{ id: 'aaaaaaaaaaaaaaa5', type: 'leaf', state: { type: 'ghost', state: { board: 7 }, icon: 'lucide-kanban', title: 'Board' } }],
      },
    ],
  },
  left: {
    id: 'bbbbbbbbbbbbbbb0',
    type: 'mobile-drawer',
    children: [{ id: 'bbbbbbbbbbbbbbb1', type: 'leaf', state: { type: 'plugin-view', state: { n: 1 }, icon: 'lucide-star', title: 'Plugin view' } }],
    currentTab: 0,
    pinned: true,
  },
  right: { id: 'ccccccccccccccc0', type: 'mobile-drawer', children: [], currentTab: 0 },
  'left-ribbon': { hiddenItems: { 'probe:Second': false, 'probe:First': false } },
  active: 'aaaaaaaaaaaaaaa2',
  lastOpenFiles: ['Welcome.md', 'Other.md'],
};

function setup(layout: unknown = LAYOUT): FakeApp {
  return createFakeApp({
    files: { 'Welcome.md': 'hello', 'Other.md': 'other' },
    adapterFiles: layout === null ? {} : { '.obsidian/workspace-mobile.json': JSON.stringify(layout) },
  });
}

/** Records the four held-back events plus `layout-ready`, in the order listeners see them. */
function recordEvents(fake: FakeApp, into: string[]): void {
  const { workspace } = fake;
  workspace.on('layout-ready', () => into.push(`layout-ready ready=${workspace.layoutReady} queue=${workspace.onLayoutReadyCallbacks === null ? 'null' : 'array'}`));
  workspace.on('active-leaf-change', (leaf) => into.push(`active-leaf-change ${(leaf as WorkspaceLeaf | null)?.id ?? 'null'}`));
  workspace.on('file-open', (file) => into.push(`file-open ${file?.path ?? 'null'} activeLeaf=${workspace.activeLeaf ? 'set' : 'null'}`));
  workspace.on('layout-change', () => into.push('layout-change'));
  workspace.on('resize', () => into.push('resize'));
}

beforeEach(() => {
  PluginView.log = [];
  NoteView.opened = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('phase 3: construction', () => {
  it('leaves the four splits and the active leaf null, not undefined', () => {
    const { workspace } = setup();
    for (const key of ['leftSplit', 'rightSplit', 'rootSplit', 'floatingSplit', 'activeLeaf', 'activeTabGroup', '_activeEditor', 'layoutReadyCallbacksDone'] as const) {
      expect(Object.hasOwn(workspace, key), key).toBe(true);
      expect(workspace[key], key).toBeNull();
    }
    expect(workspace.layoutReady).toBe(false);
    expect(workspace.onLayoutReadyCallbacks).toEqual([]);
    expect(workspace.editorExtensions).toEqual([]);
    expect(workspace.hoverLinkSources).toEqual({});
  });

  it('has both ribbons, usable at once, and builds nothing inside the workspace element', () => {
    const { workspace, app } = setup();
    expect(workspace.containerEl).toBe(app.dom.workspaceEl);
    expect(workspace.containerEl.childElementCount).toBe(0);
    expect(workspace.leftRibbon.containerEl.className).toContain('side-dock-ribbon mod-primary');
    expect(workspace.leftRibbon.ribbonItemsEl.className).toBe('side-dock-actions');
    expect(workspace.leftRibbon.ribbonSettingEl.className).toBe('side-dock-settings');
    expect(workspace.rightRibbon.items).toEqual([]);
  });

  it('keeps the observed own properties as ordinary properties', () => {
    const { workspace } = setup();
    const own = [
      'leftSplit', 'rightSplit', 'rootSplit', 'floatingSplit', 'leftRibbon', 'rightRibbon', 'activeLeaf', 'activeTabGroup', 'containerEl',
      'layoutReady', 'onLayoutReadyCallbacks', 'layoutReadyCallbacksDone', 'hoverLinkSources', 'editorExtensions', 'editorSuggest',
      'protocolHandler', 'recentFileTracker', 'lastActiveFile', 'undoHistory', 'scope', 'mobileFileInfos', 'leftSidebarToggleButtonEl',
      'rightSidebarToggleButtonEl', 'requestSaveLayout', 'requestResize', 'requestActiveLeafEvents', 'requestUpdateLayout', 'requestLayoutChangeEvents',
    ];
    for (const key of own) expect(Object.hasOwn(workspace, key), key).toBe(true);
  });

  it('puts the navigation bar after the status bar and keeps the mobile objects non-null', () => {
    const { app } = setup();
    expect(app.dom.statusBarEl.nextElementSibling).toBe(app.mobileNavbar.containerEl);
    expect(app.mobileNavbar.containerEl.className).toBe('mobile-navbar mod-raised');
    expect(app.mobileTabSwitcher).toBeTruthy();
    expect(app.mobileQuickActions).toBeTruthy();
  });
});

describe('phase 3.8: the registrar', () => {
  it('registers the five view types, their extensions, the commands and the two protocol actions', () => {
    const { app } = setup();
    registerBuiltins(app);
    expect(Object.keys(app.viewRegistry.viewByType).sort()).toEqual(['audio', 'empty', 'image', 'pdf', 'video']);
    expect(app.viewRegistry.getTypeByExtension('png')).toBe('image');
    expect(app.viewRegistry.getTypeByExtension('opus')).toBe('audio');
    expect(app.viewRegistry.getTypeByExtension('mkv')).toBe('video');
    expect(app.viewRegistry.getTypeByExtension('pdf')).toBe('pdf');
    // `md` and `markdown` are editor/'s; a plugin registering `kanban` or `canvas` must not collide.
    expect(app.viewRegistry.getTypeByExtension('md')).toBeUndefined();
    for (const id of ['workspace:new-tab', 'workspace:close', 'workspace:split-vertical', 'workspace:split-horizontal', 'workspace:next-tab', 'workspace:previous-tab', 'workspace:toggle-pin', 'app:toggle-left-sidebar', 'app:toggle-right-sidebar', 'app:go-back', 'app:go-forward']) {
      expect(app.commands.findCommand(id), id).toBeTruthy();
    }
    expect(app.commands.findCommand('workspace:new-tab')?.hotkeys).toEqual([{ modifiers: ['Mod'], key: 'T' }]);
    expect([...app.workspace.protocolHandler.handlers.keys()].sort()).toEqual(['new', 'open']);
  });

  it('commands report "not available" before there is a layout instead of throwing', () => {
    const { app } = setup();
    registerBuiltins(app);
    for (const command of Object.values(app.commands.commands)) expect(command.checkCallback?.(true), command.id).toBe(false);
  });
});

describe('phase 5: a community plugin onload before the layout exists', () => {
  it('answers the load-path members with empty results and never throws', () => {
    const fake = setup();
    const { workspace, app } = fake;
    registerBuiltins(app);
    app.plugins.loadingPluginId = 'probe';

    expect(workspace.layoutReady).toBe(false);
    expect(workspace.rootSplit).toBeNull();
    expect(workspace.floatingSplit?.children).toBeUndefined();
    expect(workspace.getLeavesOfType('plugin-view')).toEqual([]);
    const seen: unknown[] = [];
    workspace.iterateAllLeaves((leaf) => seen.push(leaf));
    workspace.iterateRootLeaves((leaf) => seen.push(leaf));
    expect(seen).toEqual([]);
    expect(() => workspace.detachLeavesOfType('plugin-view')).not.toThrow();
    expect(workspace.getActiveViewOfType(ItemView as unknown as O.Constructor<O.ItemView>)).toBeNull();
    expect(workspace.getActiveFile()).toBeNull();
    expect(workspace.activeEditor).toBeNull();
    expect(workspace.getLeafById('aaaaaaaaaaaaaaa2')).toBeNull();
    expect(workspace.getMostRecentLeaf()).toBeNull();
    expect(workspace.getLeftLeaf(false)).toBeNull();
    expect(workspace.getRightLeaf(false)).toBeNull();
    expect(workspace.getLayout()).toEqual({});
    expect(() => workspace.updateOptions()).not.toThrow();
    expect(() => workspace.requestSaveLayout()).not.toThrow();
  });

  it('queues onLayoutReady with the loading plugin id and does not run it', () => {
    const { workspace, app } = setup();
    app.plugins.loadingPluginId = 'probe';
    const callback = vi.fn();
    workspace.onLayoutReady(callback);
    app.plugins.loadingPluginId = null;
    workspace.onLayoutReady(callback);
    expect(callback).not.toHaveBeenCalled();
    expect(workspace.onLayoutReadyCallbacks).toEqual([
      { pluginId: 'probe', callback },
      { pluginId: null, callback },
    ]);
  });

  it('takes ribbon buttons in the documented shape', () => {
    const { workspace } = setup();
    const callback = vi.fn();
    const button = workspace.leftRibbon.addRibbonItemButton('probe:First', 'lucide-star', 'First', callback);
    expect(button.className).toBe('clickable-icon side-dock-ribbon-action');
    expect(button.getAttribute('aria-label')).toBe('First');
    expect(button.getAttribute('data-tooltip-position')).toBe('right');
    expect(button.getAttribute('data-tooltip-delay')).toBe('300');
    expect(button.children.length).toBe(1);
    expect(button.firstElementChild?.tagName.toLowerCase()).toBe('svg');
    expect(workspace.leftRibbon.ribbonItemsEl.lastElementChild).toBe(button);
    button.click();
    expect(callback).toHaveBeenCalledTimes(1);
    expect(workspace.leftRibbon.items).toEqual([{ id: 'probe:First', icon: 'lucide-star', title: 'First', hidden: false, callback, buttonEl: button }]);
  });

  it('delivers ungated events at once: hover sources, css-change, plugin-defined names', () => {
    const { workspace } = setup();
    const log: string[] = [];
    workspace.on('hover-link-sources-changed', () => log.push('hover'));
    workspace.on('css-change', (info?: { source?: string }) => log.push(`css ${info?.source ?? ''}`));
    workspace.on('dataview:refresh-views', (a: number, b: string) => log.push(`custom ${a} ${b}`));
    workspace.registerHoverLinkSource('kanban', { display: 'Kanban', defaultMod: true });
    workspace.trigger('css-change', { source: 'style-settings' });
    workspace.trigger('dataview:refresh-views', 1, 'x');
    expect(log).toEqual(['hover', 'css style-settings', 'custom 1 x']);
    expect(workspace.hoverLinkSources).toEqual({ kanban: { display: 'Kanban', defaultMod: true } });
    workspace.unregisterHoverLinkSource('kanban');
    expect(workspace.hoverLinkSources).toEqual({});
    expect(log.at(-1)).toBe('hover');
  });

  it('keeps the identity of editorExtensions and throws on a duplicate protocol action', () => {
    const { workspace, app } = setup();
    registerBuiltins(app);
    const extensions = workspace.editorExtensions;
    const extension: never[] = [];
    workspace.registerEditorExtension(extension);
    expect(workspace.editorExtensions).toBe(extensions);
    expect(extensions).toEqual([extension]);
    workspace.unregisterEditorExtension(extension);
    expect(extensions).toEqual([]);
    expect(() => workspace.registerObsidianProtocolHandler('open', () => undefined)).toThrow('Action "open" is already registered as a handler.');
    expect(workspace.protocolHandlers).toBe(workspace.protocolHandler.handlers);
  });

  it('hands out a leaf from getLeaf that becomes a tab once the layout loads', async () => {
    const fake = setup();
    const { workspace, app } = fake;
    registerNoteView(app);
    const early = workspace.getLeaf(true);
    expect(early).toBeInstanceOf(WorkspaceLeaf);
    expect(workspace.rootSplit).toBeNull();
    await workspace.loadLayout();
    expect(early.getRoot()).toBe(workspace.rootSplit);
  });
});

describe('phase 7.2: loadLayout', () => {
  async function load(): Promise<{ fake: FakeApp; events: string[] }> {
    const fake = setup();
    const { app } = fake;
    registerBuiltins(app);
    registerNoteView(app);
    app.viewRegistry.registerView('plugin-view', (leaf) => new PluginView(leaf) as unknown as O.View);
    const events: string[] = [];
    recordEvents(fake, events);
    await fake.workspace.loadLayout();
    return { fake, events };
  }

  it('builds the tree with drawers as sidebars and holds the four events back', async () => {
    const { fake, events } = await load();
    const { workspace } = fake;
    await sleep(30);
    expect(events).toEqual([]);
    expect(workspace.layoutReady).toBe(false);
    expect(workspace.rootSplit).toBeInstanceOf(WorkspaceRoot);
    expect(workspace.leftSplit).toBeInstanceOf(WorkspaceMobileDrawer);
    expect(workspace.rightSplit).toBeInstanceOf(WorkspaceMobileDrawer);
    expect(workspace.leftSplit).not.toBeInstanceOf(WorkspaceSidedock);
    expect(workspace.floatingSplit?.children).toEqual([]);
    expect(workspace.onLayoutReadyCallbacks).toEqual([]);
    expect([...workspace.containerEl.children].map((el) => el.className.split(' ').slice(0, 3).join(' '))).toEqual([
      'workspace-drawer mod-primary mod-left',
      'workspace-split mod-vertical mod-root',
      'workspace-drawer mod-secondary mod-right',
      'workspace-drawer-backdrop',
    ]);
  });

  it('gives visible leaves their real view, with layoutReady still false inside onOpen', async () => {
    const { fake } = await load();
    const { workspace } = fake;
    const welcome = workspace.getLeafById('aaaaaaaaaaaaaaa2') as WorkspaceLeaf;
    expect(welcome.view).toBeInstanceOf(NoteView);
    expect((welcome.view as unknown as NoteView).file?.path).toBe('Welcome.md');
    expect((welcome.view as unknown as NoteView).text).toBe('hello');
    expect(NoteView.opened).toBe(1);
    // The left drawer is docked and open on the tablet profile of the test environment.
    expect(PluginView.log).toEqual(['onOpen layoutReady=false']);
  });

  it('keeps a hidden tab deferred: saved type, title, icon and state without building the view', async () => {
    const { fake } = await load();
    const other = fake.workspace.getLeafById('aaaaaaaaaaaaaaa3') as WorkspaceLeaf;
    expect(other.isDeferred).toBe(true);
    expect(other.view.getViewType()).toBe('note');
    expect(other.getDisplayText()).toBe('Other');
    expect(other.view.containerEl.getAttribute('data-type')).toBe('undefined');
    expect(other.view.containerEl.childElementCount).toBe(0);
    expect(other.tabHeaderEl.getAttribute('data-type')).toBe('note');
    expect(other.getViewState()).toEqual({ type: 'note', state: { file: 'Other.md' }, icon: 'lucide-file', title: 'Other' });
    expect(fake.workspace.getLeavesOfType('note').map((leaf) => leaf.id)).toEqual(['aaaaaaaaaaaaaaa2', 'aaaaaaaaaaaaaaa3']);
    await other.loadIfDeferred();
    expect(other.isDeferred).toBe(false);
    expect(other.view).toBeInstanceOf(NoteView);
    expect(NoteView.opened).toBe(2);
  });

  it('makes a second caller wait for a deferred load that is under way', async () => {
    const { fake } = await load();
    const other = fake.workspace.getLeafById('aaaaaaaaaaaaaaa3') as WorkspaceLeaf;
    const first = other.loadIfDeferred();
    // The real view is in place already; its saved state is not.
    expect(other.isDeferred).toBe(false);
    expect((other.view as unknown as NoteView).file).toBeNull();
    await other.loadIfDeferred();
    expect((other.view as unknown as NoteView).file?.path).toBe('Other.md');
    await first;
  });

  it('shows an unregistered view type through a placeholder that keeps the state', async () => {
    const { fake } = await load();
    const ghost = fake.workspace.getLeafById('aaaaaaaaaaaaaaa5') as WorkspaceLeaf;
    expect(ghost.isDeferred).toBe(false);
    expect(ghost.view.getViewType()).toBe('ghost');
    expect(ghost.getViewState()).toEqual({ type: 'ghost', state: { board: 7 }, icon: 'lucide-kanban', title: 'Board' });
    expect(ghost.view.containerEl.getAttribute('data-type')).toBe('ghost');
  });

  it('restores through the methods plugins patch and ends with a non-null active leaf', async () => {
    const fake = setup();
    const { app, workspace } = fake;
    registerBuiltins(app);
    registerNoteView(app);
    const setViewState = vi.spyOn(WorkspaceLeaf.prototype, 'setViewState');
    const setActiveLeaf = vi.fn(workspace.setActiveLeaf);
    // Patched on the instance, the way Kanban does it.
    workspace.setActiveLeaf = setActiveLeaf as unknown as typeof workspace.setActiveLeaf;
    await workspace.loadLayout();
    expect(setViewState.mock.calls.map(([state]) => state.type).sort()).toEqual(['ghost', 'note', 'plugin-view']);
    expect(setActiveLeaf).toHaveBeenCalled();
    expect(workspace.activeLeaf?.id).toBe('aaaaaaaaaaaaaaa2');
    expect(workspace.activeTabGroup?.id).toBe('aaaaaaaaaaaaaaa1');
    setViewState.mockRestore();
  });

  it('applies the saved ribbon order', async () => {
    const fake = setup();
    const { workspace } = fake;
    workspace.leftRibbon.addRibbonItemButton('probe:First', 'lucide-star', 'First', () => undefined);
    workspace.leftRibbon.addRibbonItemButton('probe:Second', 'lucide-star', 'Second', () => undefined);
    await workspace.loadLayout();
    expect([...workspace.leftRibbon.ribbonItemsEl.children].map((el) => el.getAttribute('aria-label'))).toEqual(['Second', 'First']);
    expect(workspace.leftSplit.innerEl.firstElementChild).toBe(workspace.leftRibbon.containerEl);
  });

  it.each([
    ['a missing file', null],
    ['unparseable JSON', '{ nope'],
    ['a layout of the wrong shape', { main: 'x', left: 3 }],
    ['an active id that does not exist', { ...LAYOUT, active: 'ffffffffffffffff' }],
    ['a main area without tabs', { ...LAYOUT, main: { type: 'split', children: [] } }],
  ])('falls back to something usable for %s', async (_name, layout) => {
    const fake = createFakeApp({
      files: { 'Welcome.md': 'hello', 'Other.md': 'other' },
      adapterFiles: layout === null ? {} : { '.obsidian/workspace-mobile.json': typeof layout === 'string' ? layout : JSON.stringify(layout) },
    });
    registerBuiltins(fake.app);
    registerNoteView(fake.app);
    await fake.workspace.loadLayout();
    const { workspace } = fake;
    expect(workspace.rootSplit).toBeInstanceOf(WorkspaceRoot);
    expect(workspace.activeLeaf).toBeInstanceOf(WorkspaceLeaf);
    expect(workspace.activeLeaf?.getRoot()).toBe(workspace.rootSplit);
    expect(workspace.activeLeaf?.id).toMatch(HEX);
    expect(fake.writes).toEqual([]);
  });
});

describe('phase 8.1: markLayoutReady', () => {
  it('fires layout-ready inside the call, then active-leaf-change, file-open, the callbacks one per task, then layout-change', async () => {
    const fake = setup();
    const { app, workspace } = fake;
    registerBuiltins(app);
    registerNoteView(app);
    const events: string[] = [];
    recordEvents(fake, events);

    app.plugins.loadingPluginId = 'first';
    workspace.onLayoutReady(() => {
      events.push(`callback first ready=${workspace.layoutReady} root=${workspace.rootSplit ? 'set' : 'null'} active=${workspace.activeLeaf ? 'set' : 'null'}`);
      // Registered from inside a draining callback: runs synchronously, before the ones still queued.
      workspace.onLayoutReady(() => events.push('callback nested'));
      queueMicrotask(() => events.push('microtask after first'));
    });
    app.plugins.loadingPluginId = 'second';
    workspace.onLayoutReady(() => events.push('callback second'));
    app.plugins.loadingPluginId = null;
    // Registered from a layout-ready listener: joins the queue, because the queue still exists then.
    workspace.on('layout-ready', () => workspace.onLayoutReady(() => events.push('callback from listener')));

    // A fake clock for the whole sequence. With the real one, a busy machine can let the 10 ms
    // layout-change timer fire between two callbacks, which is the "unless they are slow" case of
    // PL §4.4 and not what this test is about.
    vi.useFakeTimers();
    await workspace.loadLayout();
    expect(events).toEqual([]);

    workspace.markLayoutReady();
    // Synchronously: only layout-ready has been delivered.
    expect(events).toEqual(['layout-ready ready=true queue=array']);
    expect(workspace.layoutReady).toBe(true);
    expect(workspace.onLayoutReadyCallbacks).toBeNull();
    expect(workspace.layoutReadyCallbacksDone).toBeInstanceOf(Promise);

    // Well inside the first 10 ms: the active-leaf timer and every callback have run, layout-change has not.
    for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(1);
    expect(events.at(-1)).toBe('callback from listener');
    expect(events).not.toContain('layout-change');
    await vi.advanceTimersByTimeAsync(40);
    await workspace.layoutReadyCallbacksDone;
    vi.useRealTimers();
    expect(events).toEqual([
      'layout-ready ready=true queue=array',
      'active-leaf-change aaaaaaaaaaaaaaa2',
      'file-open Welcome.md activeLeaf=set',
      'callback first ready=true root=set active=set',
      'callback nested',
      'microtask after first',
      'callback second',
      'callback from listener',
      'layout-change',
      'resize',
    ]);

    const late = vi.fn();
    workspace.onLayoutReady(late);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('keeps draining when a callback throws or rejects, and names the plugin', async () => {
    const { FakeNotice } = await import('./testing-ui');
    FakeNotice.messages = [];
    const fake = setup();
    const { app, workspace } = fake;
    registerBuiltins(app);
    registerNoteView(app);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ran: string[] = [];
    app.plugins.loadingPluginId = 'broken';
    workspace.onLayoutReady(() => {
      throw new Error('boom');
    });
    workspace.onLayoutReady(() => Promise.reject(new Error('async boom')));
    app.plugins.loadingPluginId = 'fine';
    workspace.onLayoutReady(() => ran.push('fine'));
    await workspace.loadLayout();
    workspace.markLayoutReady();
    await workspace.layoutReadyCallbacksDone;
    await sleep(0);
    expect(ran).toEqual(['fine']);
    expect(FakeNotice.messages.filter((message) => message.includes('broken'))).toHaveLength(1);
    expect(error).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });

  it('rebuilds loaded leaves when their view type is registered or unregistered, keeping the state', async () => {
    const fake = setup();
    const { app, workspace } = fake;
    registerBuiltins(app);
    registerNoteView(app);
    await workspace.loadLayout();
    const ghost = workspace.getLeafById('aaaaaaaaaaaaaaa5') as WorkspaceLeaf;

    // Before readiness the registry does not touch leaves.
    class GhostView extends PluginView {
      getViewType(): string {
        return 'ghost';
      }
    }
    workspace.markLayoutReady();
    await workspace.layoutReadyCallbacksDone;

    app.viewRegistry.registerView('ghost', (leaf) => new GhostView(leaf) as unknown as O.View);
    await sleep(0);
    expect(ghost.view).toBeInstanceOf(GhostView);
    expect((ghost.view as unknown as GhostView).state).toEqual({ board: 7 });

    app.viewRegistry.unregisterView('ghost');
    await sleep(0);
    expect(ghost.view).not.toBeInstanceOf(GhostView);
    expect(ghost.view.getViewType()).toBe('ghost');
    expect(ghost.getViewState().state).toEqual({ board: 7 });
    expect(ghost.history.backHistory).toEqual([]);
  });

  it('updateOptions is a no-op before readiness and reaches Markdown views after', async () => {
    const { MarkdownView } = await import('../editor/markdown-view');
    const fake = setup();
    const { app, workspace } = fake;
    registerBuiltins(app);
    registerNoteView(app);
    await workspace.loadLayout();
    const leaf = workspace.activeLeaf as WorkspaceLeaf;
    const updateOptions = vi.fn();
    // A stand-in that passes `instanceof MarkdownView` without running the skeleton's constructor.
    const markdown = Object.assign(Object.create(MarkdownView.prototype), { updateOptions, getViewType: () => 'markdown', scope: null });
    leaf.view = markdown;
    workspace.updateOptions();
    expect(updateOptions).not.toHaveBeenCalled();
    workspace.layoutReady = true;
    workspace.updateOptions();
    expect(updateOptions).toHaveBeenCalledTimes(1);
    expect(workspace.activeEditor).toBe(markdown);
    workspace.activeEditor = markdown;
    expect(workspace._activeEditor).toBeNull();
    const embed = { app, file: null, hoverPopover: null } as unknown as O.MarkdownFileInfo;
    workspace.activeEditor = embed;
    expect(workspace.activeEditor).toBe(embed);
    workspace.unsetActiveEditor(embed);
    expect(workspace.activeEditor).toBe(markdown);
  });
});
