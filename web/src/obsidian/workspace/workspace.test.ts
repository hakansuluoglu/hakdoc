// The workspace after the layout is ready: creating and finding leaves, the active leaf and its
// events, splits and tab groups, drawers, the two profiles, and the layout file.
import type * as O from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform } from '../base/platform';
import { registerBuiltins } from './builtins';
import { EmptyView } from './empty-view';
import { WorkspaceMobileDrawer, WorkspaceSplit, WorkspaceTabs } from './items';
import type { WorkspaceLeaf } from './leaf';
import { bootLayout, createFakeApp, NoteView, registerNoteView, sleep, type FakeApp } from './testing';
import { ItemView } from './views';

vi.mock('../ui/menu', async () => {
  const ui = await import('./testing-ui');
  return { Menu: ui.FakeMenu, MenuItem: ui.FakeMenuItem, MenuSeparator: class {} };
});
vi.mock('../ui/notice', async () => {
  const ui = await import('./testing-ui');
  return { Notice: ui.FakeNotice };
});

class PaneView extends ItemView {
  navigation = false;

  getViewType(): string {
    return 'pane';
  }

  getDisplayText(): string {
    return 'Pane';
  }
}

const LAYOUT_PATH = '.obsidian/workspace-mobile.json';
const FILES = { 'Welcome.md': 'hello', 'Notes/Other.md': 'other', 'Notes/Third.md': 'third' };

async function boot(options: { layout?: unknown; desktop?: unknown; files?: Record<string, string> } = {}): Promise<FakeApp> {
  const adapterFiles: Record<string, string> = {};
  if (options.layout !== undefined) adapterFiles[LAYOUT_PATH] = JSON.stringify(options.layout);
  if (options.desktop !== undefined) adapterFiles['.obsidian/workspace.json'] = JSON.stringify(options.desktop);
  const fake = createFakeApp({ files: options.files ?? FILES, adapterFiles });
  registerBuiltins(fake.app);
  registerNoteView(fake.app);
  fake.app.viewRegistry.registerView('pane', (leaf) => new PaneView(leaf) as unknown as O.View);
  await bootLayout(fake);
  return fake;
}

function setProfile(fake: FakeApp, profile: 'phone' | 'tablet'): void {
  Platform.isPhone = profile === 'phone';
  Platform.isTablet = profile === 'tablet';
  fake.workspace.onProfileChange();
}

afterEach(() => {
  Platform.isPhone = false;
  Platform.isTablet = true;
  vi.useRealTimers();
});

describe('default layout', () => {
  it('has one empty tab in the main area and both drawers, with only registered panes', async () => {
    const fake = await boot();
    const { workspace } = fake;
    expect(workspace.getRootTabGroups()).toHaveLength(1);
    expect(workspace.activeLeaf?.view).toBeInstanceOf(EmptyView);
    // None of the default panes (file explorer, search, …) is registered in this test.
    expect(workspace.leftSplit.children).toEqual([]);
    expect(workspace.rightSplit.children).toEqual([]);
    expect(workspace.leftSplit.pinned).toBe(true);
    expect(workspace.leftSplit.collapsed).toBe(false);
    expect(workspace.rightSplit.collapsed).toBe(true);
    expect(workspace.containerEl.className).toBe('workspace is-left-sidedock-open is-primary-sidedock-open');
  });

  it('puts the default panes that are registered into the drawers', async () => {
    const fake = createFakeApp({ files: FILES });
    registerBuiltins(fake.app);
    for (const type of ['file-explorer', 'search', 'outline']) {
      fake.app.viewRegistry.registerView(type, (leaf) => {
        const view = new PaneView(leaf);
        view.getViewType = () => type;
        return view as unknown as O.View;
      });
    }
    await bootLayout(fake);
    const { workspace } = fake;
    expect(workspace.leftSplit.children.map((leaf) => leaf.view.getViewType())).toEqual(['file-explorer', 'search']);
    expect(workspace.rightSplit.children.map((leaf) => leaf.view.getViewType())).toEqual(['outline']);
    // The layout of a new vault has no names for its panes, and a pane that waits for its first
    // showing would be a blank row in the drawer's pane picker: each is built once after start-up.
    await vi.waitFor(() => expect([...workspace.leftSplit.children, ...workspace.rightSplit.children].map((leaf) => leaf.isDeferred)).toEqual([false, false, false]));
    expect(workspace.leftSplit.children.map((leaf) => leaf.getDisplayText())).toEqual(['Pane', 'Pane']);
    expect(workspace.rightSplit.collapsed).toBe(true);
  });

  it('leaves a hidden pane waiting when the saved layout knows its name', async () => {
    const fake = createFakeApp({ files: FILES });
    registerBuiltins(fake.app);
    for (const type of ['file-explorer', 'search']) {
      fake.app.viewRegistry.registerView(type, (leaf) => {
        const view = new PaneView(leaf);
        view.getViewType = () => type;
        return view as unknown as O.View;
      });
    }
    const leaf = (type: string, title: string): unknown => ({ type: 'leaf', state: { type, state: {}, icon: 'lucide-search', title } });
    await fake.app.vault.adapter.write(
      '.obsidian/workspace-mobile.json',
      JSON.stringify({
        main: { type: 'split', direction: 'vertical', children: [{ type: 'tabs', children: [{ type: 'leaf', state: { type: 'empty', state: {} } }] }] },
        left: { type: 'mobile-drawer', children: [leaf('file-explorer', 'Files'), leaf('search', 'Search')], currentTab: 0, pinned: true },
        right: { type: 'mobile-drawer', children: [], currentTab: 0, pinned: true, collapsed: true },
      }),
    );
    await bootLayout(fake);
    const { workspace } = fake;
    await workspace.layoutReadyCallbacksDone;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(workspace.leftSplit.children.map((item) => item.isDeferred)).toEqual([false, true]);
    expect(workspace.leftSplit.children.map((item) => item.getDisplayText())).toEqual(['Pane', 'Search']);
  });
});

describe('panes without a name are built once after start-up', () => {
  const EMPTY_MAIN = { type: 'split', direction: 'vertical', children: [{ type: 'tabs', children: [{ type: 'leaf', state: { type: 'empty', state: {} } }] }] };
  const NO_DRAWER = { type: 'mobile-drawer', children: [], currentTab: 0, pinned: true, collapsed: true };
  const noteTab = (path: string, extra: Record<string, unknown> = {}): unknown => ({ type: 'leaf', state: { type: 'note', state: { file: path } }, ...extra });

  /** A pane whose opening takes a moment, as a plugin's does (settings, a request). */
  class SlowPane extends PaneView {
    static opened = 0;
    protected async onOpen(): Promise<void> {
      SlowPane.opened += 1;
      await sleep(30);
    }
  }

  it('does not build a pane that was closed while the others were being built', async () => {
    SlowPane.opened = 0;
    const fake = createFakeApp({
      files: FILES,
      adapterFiles: {
        [LAYOUT_PATH]: JSON.stringify({
          main: EMPTY_MAIN,
          left: { type: 'mobile-drawer', children: ['slow', 'slow', 'slow'].map((type) => ({ type: 'leaf', state: { type, state: {} } })), currentTab: 0, pinned: true },
          right: NO_DRAWER,
        }),
      },
    });
    registerBuiltins(fake.app);
    fake.app.viewRegistry.registerView('slow', (leaf) => new SlowPane(leaf) as unknown as O.View);
    const { workspace } = fake;
    await workspace.loadLayout();
    workspace.markLayoutReady();
    await workspace.layoutReadyCallbacksDone;
    const [, second, third] = workspace.leftSplit.children as WorkspaceLeaf[];
    // The second pane is being built; the third is closed before its turn.
    await sleep(5);
    third!.detach();
    await sleep(200);
    expect(second!.isDeferred).toBe(false);
    expect(third!.isDeferred).toBe(true);
    expect(SlowPane.opened).toBe(2);
  });

  it('does not let a hidden linked tab it builds take the note on screen along', async () => {
    const fake = createFakeApp({
      files: FILES,
      adapterFiles: {
        [LAYOUT_PATH]: JSON.stringify({
          main: { type: 'split', direction: 'vertical', children: [{ type: 'tabs', currentTab: 0, children: [noteTab('Welcome.md', { group: 'g1' }), noteTab('Notes/Other.md', { group: 'g1' })] }] },
          left: { ...NO_DRAWER, collapsed: false },
          right: NO_DRAWER,
        }),
      },
    });
    registerBuiltins(fake.app);
    registerNoteView(fake.app);
    const opens: Array<string | null> = [];
    fake.workspace.on('file-open', (file: O.TFile | null) => opens.push(file?.path ?? null));
    await bootLayout(fake);
    await sleep(100);
    const active = fake.workspace.activeLeaf as WorkspaceLeaf;
    expect((active.view as unknown as NoteView).file?.path).toBe('Welcome.md');
    expect(active.history.backHistory).toEqual([]);
    expect(opens).toEqual(['Welcome.md']);
  });

  it('saves what the tab held, not the half-built view, when the layout is written during the build', async () => {
    /** A file view of a plugin that opens slowly: until its state is set it has no file. */
    class SlowNote extends NoteView {
      getViewType(): string {
        return 'slow-note';
      }
      protected async onOpen(): Promise<void> {
        await sleep(150);
      }
    }
    const fake = createFakeApp({
      files: FILES,
      adapterFiles: {
        [LAYOUT_PATH]: JSON.stringify({
          main: { type: 'split', direction: 'vertical', children: [{ type: 'tabs', currentTab: 0, children: [noteTab('Welcome.md'), { type: 'leaf', state: { type: 'slow-note', state: { file: 'Notes/Other.md' } } }] }] },
          left: { ...NO_DRAWER, collapsed: false },
          right: NO_DRAWER,
        }),
      },
    });
    registerBuiltins(fake.app);
    registerNoteView(fake.app);
    fake.app.viewRegistry.registerView('slow-note', (leaf) => new SlowNote(leaf) as unknown as O.View);
    await bootLayout(fake);
    await sleep(40);
    // The page goes to the background in the middle of the build: the layout is written now.
    fake.workspace.requestSaveLayout();
    await fake.workspace.requestSaveLayout.run();
    const during = JSON.parse(await fake.app.vault.adapter.read(LAYOUT_PATH));
    expect(during.main.children[0].children[1].state.state).toEqual({ file: 'Notes/Other.md' });
    await sleep(300);
    await fake.workspace.requestSaveLayout.run();
    const after = JSON.parse(await fake.app.vault.adapter.read(LAYOUT_PATH));
    expect(after.main.children[0].children[1].state).toMatchObject({ type: 'slow-note', state: { file: 'Notes/Other.md' }, title: 'Other' });
  });
});

describe('getLeaf and friends', () => {
  it('getLeaf(false) returns the active navigable leaf, getLeaf(true) a new tab after it', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const active = workspace.activeLeaf as WorkspaceLeaf;
    expect(workspace.getLeaf()).toBe(active);
    expect(workspace.getLeaf(false)).toBe(active);
    expect(workspace.getUnpinnedLeaf()).toBe(active);
    const tab = workspace.getLeaf(true);
    expect(tab).not.toBe(active);
    expect(tab.parent).toBe(active.parent);
    expect(active.parent.children).toEqual([active, tab]);
    // A new tab is not brought to the front by itself.
    expect(workspace.activeLeaf).toBe(active);
    expect(tab.containerEl.style.display).toBe('none');
    expect(workspace.getLeaf('tab').parent).toBe(active.parent);
    expect(workspace.getLeaf('window').parent).toBe(active.parent);
    expect(workspace.openPopoutLeaf().parent).toBe(active.parent);
    expect(() => workspace.moveLeafToPopout(active)).toThrow();
  });

  it('getLeaf(false) leaves a non-navigable or pinned leaf alone', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const active = workspace.activeLeaf as WorkspaceLeaf;
    await active.setViewState({ type: 'pane' });
    expect(workspace.getLeaf(false)).not.toBe(active);
  });

  it("getLeaf('split') makes a new tab group beside the current one", async () => {
    const fake = await boot();
    const { workspace } = fake;
    const active = workspace.activeLeaf as WorkspaceLeaf;
    const right = workspace.getLeaf('split');
    expect(workspace.rootSplit.children).toHaveLength(2);
    expect(workspace.rootSplit.children[1]).toBe(right.parent);
    expect(workspace.rootSplit.children.map((child) => child.dimension)).toEqual([50, 50]);
    expect(right.parent.containerEl.style.flexGrow).toBe('50');

    workspace.setActiveLeaf(right);
    const below = workspace.getLeaf('split', 'horizontal');
    const inner = workspace.rootSplit.children[1] as WorkspaceSplit;
    expect(inner).toBeInstanceOf(WorkspaceSplit);
    expect(inner.direction).toBe('horizontal');
    expect(inner.containerEl.className).toContain('workspace-split mod-horizontal');
    expect(inner.children).toEqual([right.parent, below.parent]);
    expect(inner.dimension).toBe(50);
    expect(workspace.getRootTabGroups()).toEqual([active.parent, right.parent, below.parent]);

    const before = workspace.createLeafBySplit(active, 'vertical', true);
    expect(workspace.rootSplit.children[0]).toBe(before.parent);
    expect(workspace.rootSplit.children.map((child) => child.dimension)).toEqual([25, 25, 50]);
  });

  it('closing the last tab of a group removes the group and folds a one-child split', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const first = workspace.activeLeaf as WorkspaceLeaf;
    const right = workspace.getLeaf('split');
    workspace.setActiveLeaf(right);
    const below = workspace.getLeaf('split', 'horizontal');
    below.detach();
    expect(workspace.rootSplit.children).toEqual([first.parent, right.parent]);
    expect(workspace.rootSplit.children.map((child) => child.dimension)).toEqual([50, 50]);
    right.detach();
    expect(workspace.rootSplit.children).toEqual([first.parent]);
    expect(first.parent.dimension).toBeNull();
    expect(workspace.activeLeaf).toBe(first);
  });

  it('createLeafInParent, splitActiveLeaf and duplicateLeaf', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const active = workspace.activeLeaf as WorkspaceLeaf;
    await active.openFile(fake.file('Welcome.md'), { eState: { scroll: 5 } });
    const inTabs = workspace.createLeafInParent(active.parent as unknown as O.WorkspaceSplit, 0);
    expect(active.parent.children[0]).toBe(inTabs);
    const inSplit = workspace.createLeafInParent(workspace.rootSplit, 1);
    expect(workspace.rootSplit.children[1]).toBe(inSplit.parent);
    expect(workspace.splitActiveLeaf('horizontal').parent).toBeInstanceOf(WorkspaceTabs);

    const copy = await workspace.duplicateLeaf(active, 'tab');
    expect(copy.parent).toBe(active.parent);
    expect(copy.getViewState().state).toEqual({ file: 'Welcome.md' });
    expect((copy.view as unknown as NoteView).eState).toEqual({ scroll: 5 });
    expect(workspace.activeLeaf).toBe(copy);
    const side = await workspace.duplicateLeaf(active, 'vertical');
    expect(side.parent).not.toBe(active.parent);
    expect((side.view as unknown as NoteView).file?.path).toBe('Welcome.md');
  });

  it('finds leaves by type, id and group, and iterates root and all', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const active = workspace.activeLeaf as WorkspaceLeaf;
    const side = workspace.getRightLeaf(false) as WorkspaceLeaf;
    await side.setViewState({ type: 'pane' });
    expect(side.parent).toBe(workspace.rightSplit);
    expect(workspace.getLeavesOfType('pane')).toEqual([side]);
    expect(workspace.getLeafById(side.id)).toBe(side);
    expect(workspace.getLeafById('nope')).toBeNull();
    const root: unknown[] = [];
    const all: unknown[] = [];
    // A truthy return value must not cut the iteration short (`leaf => list.push(leaf)` is common).
    workspace.iterateRootLeaves((leaf) => root.push(leaf));
    workspace.iterateAllLeaves((leaf) => all.push(leaf));
    workspace.getLeaf(true);
    expect(root).toEqual([active]);
    expect(all).toEqual([active, side]);
    expect(side.getContainer()).toBe(workspace.rootSplit);
    expect(side.getRoot()).toBe(workspace.rightSplit);
    expect(active.getRoot()).toBe(workspace.rootSplit);
    expect(workspace.rootSplit.doc).toBe(document);
    expect(workspace.rootSplit.win).toBe(window);
    workspace.detachLeavesOfType('pane');
    expect(workspace.getLeavesOfType('pane')).toEqual([]);
    expect(workspace.rightSplit.children).toEqual([]);
  });
});

describe('active leaf', () => {
  it('leaves the focus with a dialog that is open on top', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const first = workspace.activeLeaf as WorkspaceLeaf;
    const other = workspace.getLeaf(true);
    // The view is asked to take the focus whenever its leaf is focused.
    const asked: string[] = [];
    for (const [name, leaf] of [['first', first], ['other', other]] as const) {
      leaf.view.setEphemeralState = (state: unknown): void => {
        if ((state as { focus?: boolean } | null)?.focus) asked.push(name);
      };
    }
    const dialogEl = document.body.createDiv('modal-container');
    const inputEl = dialogEl.createEl('input', { type: 'text' });
    inputEl.focus();
    // A note that finishes opening behind the dialog becomes active, but typing stays in the dialog.
    workspace.setActiveLeaf(other, { focus: true });
    expect(workspace.activeLeaf).toBe(other);
    expect(document.activeElement).toBe(inputEl);
    expect(asked).toEqual([]);
    dialogEl.remove();
    workspace.setActiveLeaf(first, { focus: true });
    expect(asked).toEqual(['first']);
  });


  it('reports one change per task, with the leaf that ended up active', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const a = workspace.activeLeaf as WorkspaceLeaf;
    const b = workspace.getLeaf(true);
    const c = workspace.getLeaf(true);
    const events: Array<WorkspaceLeaf | null> = [];
    workspace.on('active-leaf-change', (leaf) => events.push(leaf as WorkspaceLeaf | null));
    workspace.setActiveLeaf(b);
    workspace.setActiveLeaf(c, { focus: true });
    expect(events).toEqual([]);
    expect(workspace.activeLeaf).toBe(c);
    await sleep(5);
    expect(events).toEqual([c]);
    // Setting the active leaf again is not a change.
    workspace.setActiveLeaf(c);
    workspace.setActiveLeaf(c, true, true);
    await sleep(5);
    expect(events).toEqual([c]);
    expect(a.containerEl.classList.contains('mod-active')).toBe(false);
    expect(c.containerEl.classList.contains('mod-active')).toBe(true);
    expect(c.parent.containerEl.classList.contains('mod-active')).toBe(true);
    expect(c.tabHeaderEl.className).toContain('is-active mod-active');
    expect(b.tabHeaderEl.classList.contains('is-active')).toBe(false);
    expect([a, b, c].map((leaf) => leaf.containerEl.style.display)).toEqual(['none', 'none', '']);
    expect(workspace.getMostRecentLeaf()).toBe(c);
  });

  it('resets the active editor on a change but not when the leaf is already active', async () => {
    const fake = await boot();
    const { workspace, app } = fake;
    const a = workspace.activeLeaf as WorkspaceLeaf;
    const b = workspace.getLeaf(true);
    const embed = { app, file: null, hoverPopover: null } as unknown as O.MarkdownFileInfo;
    workspace.activeEditor = embed;
    workspace.setActiveLeaf(a);
    expect(workspace._activeEditor).toBe(embed);
    workspace.setActiveLeaf(b);
    expect(workspace._activeEditor).toBeNull();
  });

  it('getActiveFile: the active file view, null for a non-file tab, the main file while a sidebar pane is active', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const files: Array<string | null> = [];
    workspace.on('file-open', (file) => files.push(file?.path ?? null));
    const note = workspace.activeLeaf as WorkspaceLeaf;
    await note.openFile(fake.file('Welcome.md'));
    await sleep(5);
    expect(workspace.getActiveFile()?.path).toBe('Welcome.md');

    const side = await workspace.ensureSideLeaf('pane', 'left', { active: true });
    await sleep(5);
    expect(workspace.activeLeaf).toBe(side);
    expect(workspace.getActiveFile()?.path).toBe('Welcome.md');
    expect(workspace.getActiveViewOfType(NoteView as unknown as O.Constructor<O.TextFileView>)).toBeNull();
    expect(workspace.getActiveFileView()).toBe(note.view);

    const empty = workspace.getLeaf(true);
    workspace.setActiveLeaf(empty);
    await sleep(5);
    expect(workspace.getActiveFile()).toBeNull();
    // file-open follows the active file: once for the note, not for the sidebar pane, once for "none".
    expect(files).toEqual(['Welcome.md', null]);
  });

  it('a click on a tab header and a touch inside a pane go through setActiveLeaf', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const a = workspace.activeLeaf as WorkspaceLeaf;
    const b = workspace.getLeaf('split');
    const setActiveLeaf = vi.spyOn(workspace, 'setActiveLeaf');
    b.containerEl.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(setActiveLeaf).toHaveBeenLastCalledWith(b, { focus: false });
    a.tabHeaderEl.click();
    expect(setActiveLeaf).toHaveBeenLastCalledWith(a, { focus: true });
    expect(workspace.activeLeaf).toBe(a);
    a.tabHeaderEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(setActiveLeaf).toHaveBeenCalledTimes(3);
  });

  it('layout-change is debounced to one event for a burst of changes', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const seen = vi.fn();
    workspace.on('layout-change', seen);
    workspace.getLeaf(true);
    workspace.getLeaf('split');
    workspace.getLeaf(true).detach();
    expect(seen).not.toHaveBeenCalled();
    await sleep(40);
    expect(seen).toHaveBeenCalledTimes(1);
  });
});

describe('opening', () => {
  it('openLinkText resolves the link, passes the subpath and honours the pane type', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const active = workspace.activeLeaf as WorkspaceLeaf;
    await workspace.openLinkText('Other#Heading', 'Welcome.md');
    expect((active.view as unknown as NoteView).file?.path).toBe('Notes/Other.md');
    expect((active.view as unknown as NoteView).eState).toEqual({ subpath: '#Heading' });

    await workspace.openLinkText('Third', 'Notes/Other.md', 'tab', { eState: { line: 2 } });
    const tab = workspace.activeLeaf as WorkspaceLeaf;
    expect(tab).not.toBe(active);
    expect((tab.view as unknown as NoteView).file?.path).toBe('Notes/Third.md');
    expect((tab.view as unknown as NoteView).eState).toEqual({ line: 2 });

    // A bare subpath means the source file itself.
    await workspace.openLinkText('#Top', 'Welcome.md', 'split');
    expect((workspace.activeLeaf?.view as unknown as NoteView).file?.path).toBe('Welcome.md');
    expect(workspace.getRootTabGroups()).toHaveLength(2);
  });

  it('openLinkText creates the note of an unresolved link', async () => {
    const fake = await boot();
    await fake.workspace.openLinkText('Brand new', 'Welcome.md');
    expect((fake.workspace.activeLeaf?.view as unknown as NoteView).file?.path).toBe('Brand new.md');
  });

  it('opens a new tab in the background when focusNewTab is off', async () => {
    const fake = await boot();
    const { workspace, app } = fake;
    (app.vault as unknown as { config: Record<string, unknown> }).config.focusNewTab = false;
    const active = workspace.activeLeaf as WorkspaceLeaf;
    const tab = workspace.getLeaf(true);
    await tab.openFile(fake.file('Welcome.md'));
    expect(workspace.activeLeaf).toBe(active);
    await tab.openFile(fake.file('Notes/Other.md'), { active: true });
    expect(workspace.activeLeaf).toBe(tab);
  });

  it('revealLeaf opens the drawer, loads a deferred view and makes the leaf active', async () => {
    const layout = {
      main: { id: '1111111111111110', type: 'split', direction: 'vertical', children: [{ id: '1111111111111111', type: 'tabs', children: [{ id: '1111111111111112', type: 'leaf', state: { type: 'empty', state: {} } }] }] },
      left: { id: '2222222222222220', type: 'mobile-drawer', children: [], currentTab: 0 },
      right: {
        id: '3333333333333330',
        type: 'mobile-drawer',
        children: [
          { id: '3333333333333331', type: 'leaf', state: { type: 'pane', state: {}, title: 'One' } },
          { id: '3333333333333332', type: 'leaf', state: { type: 'pane', state: {}, title: 'Two' } },
        ],
        currentTab: 0,
      },
    };
    const fake = await boot({ layout });
    const { workspace } = fake;
    const two = workspace.getLeafById('3333333333333332') as WorkspaceLeaf;
    expect(workspace.rightSplit.collapsed).toBe(true);
    expect(workspace.rightSplit.containerEl.style.display).toBe('none');
    expect(two.isDeferred).toBe(true);
    await workspace.revealLeaf(two);
    expect(workspace.rightSplit.collapsed).toBe(false);
    expect(workspace.rightSplit.containerEl.style.display).toBe('');
    expect(workspace.rightSplit.currentTab).toBe(1);
    expect(two.isDeferred).toBe(false);
    expect(workspace.activeLeaf).toBe(two);
    expect(workspace.containerEl.classList.contains('is-right-sidedock-open')).toBe(true);
    expect(workspace.containerEl.classList.contains('is-secondary-sidedock-open')).toBe(true);
    // An unpinned drawer lies over the content: the scrim shows, and picking a main tab puts it away.
    expect(workspace.drawerBackdropEl.style.display).toBe('');
    workspace.drawerBackdropEl.click();
    expect(workspace.rightSplit.collapsed).toBe(true);
    expect(workspace.activeLeaf?.id).toBe('1111111111111112');
  });

  it('focus returning to a pane of a closed drawer does not make that pane active again', async () => {
    const layout = {
      main: { id: '1111111111111110', type: 'split', direction: 'vertical', children: [{ id: '1111111111111111', type: 'tabs', children: [{ id: '1111111111111112', type: 'leaf', state: { type: 'empty', state: {} } }] }] },
      left: { id: '2222222222222220', type: 'mobile-drawer', children: [], currentTab: 0 },
      right: { id: '3333333333333330', type: 'mobile-drawer', children: [{ id: '3333333333333331', type: 'leaf', state: { type: 'pane', state: {}, title: 'One' } }], currentTab: 0 },
    };
    const fake = await boot({ layout });
    const { workspace } = fake;
    const pane = workspace.getLeafById('3333333333333331') as WorkspaceLeaf;
    const main = workspace.getLeafById('1111111111111112') as WorkspaceLeaf;
    await workspace.revealLeaf(pane);
    expect(workspace.activeLeaf).toBe(pane);
    // A note is opened from the pane: the main tab becomes active and the drawer is put away.
    workspace.setActiveLeaf(main, { focus: true });
    expect(workspace.rightSplit.collapsed).toBe(true);
    // A dialog that closes now hands the focus back to where it was, inside the hidden pane.
    pane.containerEl.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(workspace.activeLeaf).toBe(main);
    // In an open drawer, focus still chooses the pane.
    workspace.rightSplit.expand();
    pane.containerEl.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(workspace.activeLeaf).toBe(pane);
  });

  it('a view set active in a closed sidebar opens the sidebar only when the user asked for it', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const activation = { isActive: false };
    Object.defineProperty(window.navigator, 'userActivation', { value: activation, configurable: true });
    try {
      // Start-up code of a plugin: the pane is created and active, the sidebar stays closed.
      const quiet = workspace.getRightLeaf(false) as WorkspaceLeaf;
      await quiet.setViewState({ type: 'pane', active: true });
      expect(workspace.rightSplit.collapsed).toBe(true);
      quiet.detach();
      // The same call from a click (a ribbon button): the pane comes into view.
      activation.isActive = true;
      const shown = workspace.getRightLeaf(false) as WorkspaceLeaf;
      await shown.setViewState({ type: 'pane', active: true });
      expect(workspace.rightSplit.collapsed).toBe(false);
      expect(workspace.activeLeaf).toBe(shown);
      // Not asked to be active: nothing moves, click or not.
      workspace.rightSplit.collapse();
      const background = workspace.getRightLeaf(false) as WorkspaceLeaf;
      await background.setViewState({ type: 'pane' });
      expect(workspace.rightSplit.collapsed).toBe(true);
    } finally {
      delete (window.navigator as unknown as { userActivation?: unknown }).userActivation;
    }
  });

  it('the workspace element does not stay scrolled', async () => {
    const fake = await boot();
    const el = fake.workspace.containerEl;
    el.scrollLeft = 258;
    el.scrollTop = 40;
    el.dispatchEvent(new Event('scroll'));
    expect(el.scrollLeft).toBe(0);
    expect(el.scrollTop).toBe(0);
  });

  it('ensureSideLeaf creates once, then reuses', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const leaf = await workspace.ensureSideLeaf('pane', 'right', { state: { a: 1 } });
    expect(leaf.parent).toBe(workspace.rightSplit);
    expect(workspace.rightSplit.collapsed).toBe(false);
    const again = await workspace.ensureSideLeaf('pane', 'secondary', { reveal: false });
    expect(again).toBe(leaf);
    expect(workspace.rightSplit.children).toHaveLength(1);
    const left = await workspace.ensureSideLeaf('other-pane', 'primary', { reveal: false });
    expect(left.parent).toBe(workspace.leftSplit);
  });
});

describe('drawers and profiles', () => {
  it('builds the drawer tree of the mobile layout', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const drawer = workspace.leftSplit;
    expect(drawer).toBeInstanceOf(WorkspaceMobileDrawer);
    expect(drawer.containerEl.className).toBe('workspace-drawer mod-primary mod-left is-pinned');
    expect([...drawer.containerEl.children].map((el) => el.className.split(' ')[0])).toEqual(['workspace-drawer-inner', 'workspace-leaf-resize-handle']);
    expect([...drawer.innerEl.children].map((el) => el.className.split(' ')[0])).toEqual(['side-dock-ribbon', 'workspace-drawer-header', 'workspace-drawer-tab-container']);
    expect(drawer.innerEl.querySelector('.workspace-drawer-header-left > .workspace-drawer-header-name > label.workspace-drawer-header-switcher > .workspace-drawer-header-name-text')?.textContent).toBe('Test vault');
    expect(drawer.headerInfoEl.textContent).toBe('3 files, 1 folders');
    expect(drawer.headerEl.querySelector('.clickable-icon.workspace-drawer-header-icon.mod-raised.mod-settings')).toBeTruthy();
    expect(drawer.headerEl.querySelector('.clickable-icon.workspace-drawer-header-icon.mod-raised.mod-pin')).toBe(drawer.pinButtonEl);
    expect(drawer.tabOptionsEl.className).toBe('workspace-drawer-tab-options is-collapsed');
    expect(drawer.tabSelectEl.className).toBe('workspace-tab-header workspace-drawer-tab-select');
    expect(drawer.tabSelectEl.hasAttribute('data-ignore-swipe')).toBe(true);
    expect(drawer.activeTabContainerEl.children[1]).toBe(drawer.activeTabContentEl);
    expect(workspace.rightSplit.containerEl.className).toBe('workspace-drawer mod-secondary mod-right is-pinned');
    expect(workspace.rightSplit.headerEl.querySelector('.mod-settings')).toBeNull();

    const pane = workspace.getLeftLeaf(false) as WorkspaceLeaf;
    await pane.setViewState({ type: 'pane' });
    expect(pane.containerEl.parentElement).toBe(drawer.activeTabContentEl);
    expect(pane.tabHeaderEl.parentElement).toBe(drawer.tabOptionsListEl);
    expect(pane.tabHeaderEl.getAttribute('draggable')).toBe('false');
    expect(drawer.tabSelectTitleEl.textContent).toBe('Pane');
    drawer.tabSelectEl.click();
    expect(drawer.tabOptionsEl.classList.contains('is-collapsed')).toBe(false);
  });

  it('toggles a drawer from the toggle buttons and mirrors the state with both spellings', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const tabs = workspace.getRootTabGroups()[0] as WorkspaceTabs;
    expect(tabs.containerEl.className).toContain('mod-top mod-top-left-space mod-top-right-space mod-visible');
    expect(tabs.tabHeaderContainerEl.firstElementChild).toBe(workspace.leftSidebarToggleButtonEl);
    expect(tabs.tabHeaderContainerEl.lastElementChild).toBe(workspace.rightSidebarToggleButtonEl);
    expect(workspace.leftSidebarToggleButtonEl.className).toBe('sidebar-toggle-button mod-primary mod-left');
    expect(workspace.rightSidebarToggleButtonEl.className).toBe('sidebar-toggle-button mod-secondary mod-right');
    expect(workspace.leftSidebarToggleButtonEl.getAttribute('aria-expanded')).toBe('true');

    workspace.leftSidebarToggleButtonEl.click();
    expect(workspace.leftSplit.collapsed).toBe(true);
    expect(workspace.containerEl.className).toBe('workspace');
    workspace.rightSidebarToggleButtonEl.click();
    expect(workspace.containerEl.className).toBe('workspace is-right-sidedock-open is-secondary-sidedock-open');
    expect(workspace.rightSidebarToggleButtonEl.getAttribute('aria-expanded')).toBe('true');
    // Docked drawers need no scrim.
    expect(workspace.drawerBackdropEl.style.display).toBe('none');
    workspace.leftSplit.toggle();
    expect(workspace.containerEl.className).toBe('workspace is-right-sidedock-open is-secondary-sidedock-open is-left-sidedock-open is-primary-sidedock-open');
  });

  it('moves the sidebar toggles and the top classes when the main area is split', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const first = workspace.getRootTabGroups()[0] as WorkspaceTabs;
    const right = workspace.getLeaf('split').parent as WorkspaceTabs;
    workspace.setActiveLeaf(right.children[0] as WorkspaceLeaf);
    const below = workspace.getLeaf('split', 'horizontal').parent as WorkspaceTabs;
    const classes = (tabs: WorkspaceTabs): string[] => ['mod-top', 'mod-top-left-space', 'mod-top-right-space'].filter((cls) => tabs.containerEl.classList.contains(cls));
    expect(classes(first)).toEqual(['mod-top', 'mod-top-left-space']);
    expect(classes(right)).toEqual(['mod-top', 'mod-top-right-space']);
    expect(classes(below)).toEqual([]);
    expect(workspace.leftSidebarToggleButtonEl.parentElement).toBe(first.tabHeaderContainerEl);
    expect(workspace.rightSidebarToggleButtonEl.parentElement).toBe(right.tabHeaderContainerEl);
  });

  it('keeps leaves, views and state across a switch to the phone profile and back', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const note = workspace.activeLeaf as WorkspaceLeaf;
    await note.openFile(fake.file('Welcome.md'));
    const view = note.view as unknown as NoteView;
    view.text = 'unsaved';
    const other = workspace.getLeaf('split');
    await other.openFile(fake.file('Notes/Other.md'), { active: false });
    const otherView = other.view;
    workspace.rightSplit.expand();
    workspace.setActiveLeaf(note);
    const before = JSON.stringify(workspace.getLayout());

    setProfile(fake, 'phone');
    expect(workspace.leftSplit.collapsed).toBe(true);
    expect(workspace.rightSplit.collapsed).toBe(true);
    expect(workspace.leftSplit.containerEl.classList.contains('is-pinned')).toBe(false);
    expect(workspace.leftSplit.pinButtonEl.style.display).toBe('none');
    // One group on screen: the active one carries every top class, the other is not visible.
    for (const cls of ['mod-top', 'mod-top-left-space', 'mod-top-right-space', 'mod-visible']) expect(note.parent.containerEl.classList.contains(cls), cls).toBe(true);
    expect(other.parent.containerEl.classList.contains('mod-visible')).toBe(false);
    expect(note.view).toBe(view);
    expect(view.text).toBe('unsaved');
    expect(other.view).toBe(otherView);
    expect(JSON.stringify(workspace.getLayout())).toBe(before);
    // On the phone a drawer lies over the content and no pane is split off.
    workspace.leftSplit.expand();
    expect(workspace.drawerBackdropEl.style.display).toBe('');
    expect(workspace.getLeaf('split').parent).toBe(note.parent);
    workspace.setActiveLeaf(note, { focus: true });
    expect(workspace.leftSplit.collapsed).toBe(true);

    setProfile(fake, 'tablet');
    expect(workspace.leftSplit.collapsed).toBe(false);
    expect(workspace.rightSplit.collapsed).toBe(false);
    expect(workspace.leftSplit.containerEl.classList.contains('is-pinned')).toBe(true);
    expect(other.parent.containerEl.classList.contains('mod-visible')).toBe(true);
    expect(note.view).toBe(view);
    expect(view.text).toBe('unsaved');
  });

  it('switches from one drawer straight to the other on the phone, also while a pane of the first is active', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const note = workspace.activeLeaf as WorkspaceLeaf;
    await note.openFile(fake.file('Welcome.md'));
    const left = await workspace.ensureSideLeaf('pane', 'left', { reveal: false });
    const right = workspace.getRightLeaf(false) as WorkspaceLeaf;
    await right.setViewState({ type: 'pane' });
    setProfile(fake, 'phone');

    await workspace.revealLeaf(right);
    expect(workspace.activeLeaf).toBe(right);
    expect(workspace.rightSplit.collapsed).toBe(false);
    // Opening the left drawer closes the right one; the main area must not take the focus in between,
    // or the drawer that was just opened would be put away again.
    await workspace.revealLeaf(left);
    expect(workspace.rightSplit.collapsed).toBe(true);
    expect(workspace.leftSplit.collapsed).toBe(false);
    expect(workspace.activeLeaf).toBe(left);
    // The same through the drawer itself (its toggle button): the pane on show there becomes the active one.
    workspace.rightSplit.expand();
    expect(workspace.leftSplit.collapsed).toBe(true);
    expect(workspace.rightSplit.collapsed).toBe(false);
    expect(workspace.activeLeaf).toBe(right);
    // Closing a drawer on its own still hands the focus back to the note.
    workspace.rightSplit.collapse();
    expect(workspace.activeLeaf).toBe(note);
  });

  it('takes everything but the visible tab group out of the layout on the phone, nested splits included', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const a = workspace.activeLeaf as WorkspaceLeaf;
    const b = workspace.getLeaf('split');
    workspace.setActiveLeaf(b);
    const c = workspace.getLeaf('split', 'horizontal');
    const inner = b.parent.parent as WorkspaceSplit;
    workspace.setActiveLeaf(a);
    const shown = (): string[] => [a, b, c].map((leaf) => leaf.parent.containerEl.style.display);

    setProfile(fake, 'phone');
    expect(shown()).toEqual(['', 'none', 'none']);
    // The split that holds only hidden groups must not keep half of the screen.
    expect(inner.containerEl.style.display).toBe('none');
    workspace.setActiveLeaf(c);
    expect(shown()).toEqual(['none', 'none', '']);
    expect(inner.containerEl.style.display).toBe('');
    expect(workspace.rootSplit.containerEl.style.display).toBe('');

    setProfile(fake, 'tablet');
    expect(shown()).toEqual(['', '', '']);
    expect(inner.containerEl.style.display).toBe('');
  });

  it('pins and unpins from the header button and remembers a width', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const drawer = workspace.leftSplit;
    drawer.setPinnedSize(412.4);
    expect(drawer.containerEl.style.width).toBe('412px');
    drawer.pinButtonEl.click();
    expect(drawer.pinned).toBe(false);
    expect(drawer.containerEl.classList.contains('is-pinned')).toBe(false);
    expect(drawer.containerEl.style.width).toBe('');
    expect(drawer.pinButtonEl.getAttribute('aria-pressed')).toBe('false');
    // Still open, but now over the content.
    expect(workspace.drawerBackdropEl.style.display).toBe('');
    drawer.pinButtonEl.click();
    expect(drawer.serialize()).toMatchObject({ type: 'mobile-drawer', pinned: true, pinnedSize: 412, currentTab: 0 });
    drawer.collapse();
    expect(drawer.serialize().collapsed).toBe(true);
  });
});

describe('moving tabs', () => {
  it('reorders within a group, moves to another group and removes a group left empty', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const a = workspace.activeLeaf as WorkspaceLeaf;
    const b = workspace.getLeaf(true);
    const c = workspace.getLeaf(true);
    const group = a.parent as WorkspaceTabs;
    expect(group.children).toEqual([a, c, b]);
    workspace.moveLeaf(a, group, 3);
    expect(group.children).toEqual([c, b, a]);
    expect([...group.tabHeaderContainerInnerEl.children]).toEqual([c.tabHeaderEl, b.tabHeaderEl, a.tabHeaderEl]);
    expect(group.children[group.currentTab]).toBe(a);

    const other = workspace.getLeaf('split');
    const otherGroup = other.parent as WorkspaceTabs;
    workspace.moveLeaf(other, group, 0);
    expect(group.children).toEqual([other, c, b, a]);
    expect(workspace.getRootTabGroups()).toEqual([group]);
    expect(otherGroup.parent).toBeNull();
    expect(workspace.activeLeaf).toBe(other);
  });

  it('moves a tab into a new split, keeping its view', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const a = workspace.activeLeaf as WorkspaceLeaf;
    await a.openFile(fake.file('Welcome.md'));
    const view = a.view;
    const b = workspace.getLeaf(true);
    const group = a.parent as WorkspaceTabs;
    workspace.moveLeafToSplit(a, group, 'horizontal', true);
    expect(a.view).toBe(view);
    expect(a.parent).not.toBe(group);
    const inner = workspace.rootSplit.children[0] as WorkspaceSplit;
    expect(inner.direction).toBe('horizontal');
    expect(inner.children).toEqual([a.parent, group]);
    expect(group.children).toEqual([b]);
    expect(workspace.activeLeaf).toBe(a);
    expect(workspace.activeTabGroup).toBe(a.parent);
    // A group's only tab cannot be split off itself.
    workspace.moveLeafToSplit(b, group, 'vertical', false);
    expect(workspace.getRootTabGroups()).toHaveLength(2);
  });

  it('reopens the tab that was closed last', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const keep = workspace.activeLeaf as WorkspaceLeaf;
    const tab = workspace.getLeaf(true);
    await tab.openFile(fake.file('Notes/Other.md'), { eState: { scroll: 4 } });
    tab.detach();
    expect(workspace.activeLeaf).toBe(keep);
    await workspace.undoCloseTab();
    const reopened = workspace.activeLeaf as WorkspaceLeaf;
    expect(reopened).not.toBe(keep);
    expect((reopened.view as unknown as NoteView).file?.path).toBe('Notes/Other.md');
    expect((reopened.view as unknown as NoteView).eState).toEqual({ scroll: 4 });
  });
});

describe('the layout file', () => {
  it('serialises the tree in the reference shape', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const note = workspace.activeLeaf as WorkspaceLeaf;
    await note.openFile(fake.file('Welcome.md'));
    const second = workspace.getLeaf(true);
    await second.openFile(fake.file('Notes/Other.md'));
    second.setPinned(true);
    const pane = workspace.getRightLeaf(false) as WorkspaceLeaf;
    await pane.setViewState({ type: 'pane' });
    workspace.leftRibbon.addRibbonItemButton('probe:Open', 'lucide-star', 'Open', () => undefined);

    const layout = workspace.getLayout() as Record<string, any>;
    expect(Object.keys(layout)).toEqual(['main', 'left', 'right', 'left-ribbon', 'active', 'lastOpenFiles']);
    expect(layout.main).toEqual({
      id: workspace.rootSplit.id,
      type: 'split',
      children: [
        {
          id: note.parent.id,
          type: 'tabs',
          children: [
            { id: note.id, type: 'leaf', state: { type: 'note', state: { file: 'Welcome.md' }, icon: 'lucide-file', title: 'Welcome' } },
            { id: second.id, type: 'leaf', state: { type: 'note', state: { file: 'Notes/Other.md' }, pinned: true, icon: 'lucide-file', title: 'Other' }, pinned: true },
          ],
          currentTab: 1,
        },
      ],
      direction: 'vertical',
    });
    expect(layout.left).toEqual({ id: workspace.leftSplit.id, type: 'mobile-drawer', children: [], currentTab: 0, pinned: true });
    expect(layout.right).toEqual({
      id: workspace.rightSplit.id,
      type: 'mobile-drawer',
      children: [{ id: pane.id, type: 'leaf', state: { type: 'pane', state: {}, icon: 'lucide-file', title: 'Pane' } }],
      currentTab: 0,
      pinned: true,
      collapsed: true,
    });
    expect(layout['left-ribbon']).toEqual({ hiddenItems: { 'probe:Open': false } });
    expect(layout.active).toBe(second.id);
    expect(layout.lastOpenFiles).toEqual(['Notes/Other.md', 'Welcome.md']);
    for (const id of [layout.main.id, layout.left.id, layout.right.id, note.id]) expect(id).toMatch(/^[0-9a-f]{16}$/);
  });

  it('writes the mobile file after a change, debounced, as 2-space JSON, and only when something changed', async () => {
    const fake = await boot();
    const { workspace } = fake;
    // The default layout was never on disk: the first save writes it.
    await workspace.saveLayout();
    expect(fake.writes).toEqual([LAYOUT_PATH]);
    fake.writes.length = 0;

    vi.useFakeTimers();
    workspace.getLeaf(true);
    workspace.getLeaf(true);
    await vi.advanceTimersByTimeAsync(900);
    expect(fake.writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(fake.writes).toEqual([LAYOUT_PATH]);
    const text = fake.disk.get(LAYOUT_PATH) as string;
    expect(text).toBe(JSON.stringify(workspace.getLayout(), null, 2));
    expect(text.endsWith('}')).toBe(true);
    await workspace.saveLayout();
    expect(fake.writes).toEqual([LAYOUT_PATH]);
  });

  it('writes nothing before the layout is ready and does not rewrite a file it just loaded', async () => {
    const fake = createFakeApp({ files: FILES });
    registerBuiltins(fake.app);
    await fake.workspace.saveLayout();
    await fake.workspace.loadLayout();
    await fake.workspace.saveLayout();
    expect(fake.writes).toEqual([]);

    const loaded = await boot({ layout: (await boot()).workspace.getLayout() });
    await loaded.workspace.saveLayout();
    expect(loaded.writes).toEqual([]);
  });

  it('restores what it wrote', async () => {
    const first = await boot();
    const note = first.workspace.activeLeaf as WorkspaceLeaf;
    await note.openFile(first.file('Welcome.md'));
    const split = first.workspace.getLeaf('split', 'horizontal');
    await split.openFile(first.file('Notes/Other.md'));
    await first.workspace.getLeaf(true).openFile(first.file('Notes/Third.md'), { active: false });
    const pane = first.workspace.getLeftLeaf(false) as WorkspaceLeaf;
    await pane.setViewState({ type: 'pane' });
    first.workspace.leftSplit.setPinnedSize(380);
    const saved = first.workspace.getLayout();

    const second = await boot({ layout: saved });
    expect(second.workspace.getLayout()).toEqual(saved);
    expect(second.workspace.activeLeaf?.id).toBe(split.id);
    expect(second.workspace.leftSplit.containerEl.style.width).toBe('380px');
    // The background tab stayed deferred, and its saved state went back out unchanged.
    const background = second.workspace.getLeavesOfType('note').find((leaf) => leaf.getDisplayText() === 'Third') as WorkspaceLeaf;
    expect(background.isDeferred).toBe(true);
  });

  it('imports a desktop layout when there is no mobile one, and never writes the desktop file', async () => {
    const desktop = {
      main: { id: 'aaaaaaaaaaaaaaa0', type: 'split', direction: 'vertical', children: [{ id: 'aaaaaaaaaaaaaaa1', type: 'tabs', children: [{ id: 'aaaaaaaaaaaaaaa2', type: 'leaf', state: { type: 'note', state: { file: 'Welcome.md' }, title: 'Welcome' } }] }] },
      left: {
        id: 'bbbbbbbbbbbbbbb0',
        type: 'split',
        direction: 'horizontal',
        width: 320,
        children: [
          {
            id: 'bbbbbbbbbbbbbbb1',
            type: 'tabs',
            currentTab: 1,
            children: [
              { id: 'bbbbbbbbbbbbbbb2', type: 'leaf', state: { type: 'pane', state: {}, title: 'Files' } },
              { id: 'bbbbbbbbbbbbbbb3', type: 'leaf', state: { type: 'pane', state: {}, title: 'Search' } },
            ],
          },
          { id: 'bbbbbbbbbbbbbbb4', type: 'tabs', children: [{ id: 'bbbbbbbbbbbbbbb5', type: 'leaf', state: { type: 'pane', state: {}, title: 'Tags' } }] },
        ],
      },
      right: { id: 'ccccccccccccccc0', type: 'split', direction: 'horizontal', width: 300, collapsed: true, children: [] },
      floating: { type: 'floating', children: [{ type: 'window' }] },
      active: 'aaaaaaaaaaaaaaa2',
      lastOpenFiles: ['Welcome.md'],
    };
    const fake = await boot({ desktop });
    const { workspace } = fake;
    expect(workspace.leftSplit).toBeInstanceOf(WorkspaceMobileDrawer);
    expect(workspace.leftSplit.children.map((leaf) => leaf.id)).toEqual(['bbbbbbbbbbbbbbb2', 'bbbbbbbbbbbbbbb3', 'bbbbbbbbbbbbbbb5']);
    // The tab that was on show in the sidebar is on show in the drawer, the others wait.
    expect(workspace.leftSplit.children.map((leaf) => leaf.isDeferred)).toEqual([true, false, true]);
    expect(workspace.leftSplit.currentTab).toBe(1);
    expect(workspace.leftSplit.pinned).toBe(true);
    expect(workspace.leftSplit.pinnedSize).toBe(320);
    expect(workspace.leftSplit.collapsed).toBe(false);
    expect(workspace.rightSplit.collapsed).toBe(true);
    expect(workspace.activeLeaf?.id).toBe('aaaaaaaaaaaaaaa2');
    expect((workspace.activeLeaf?.view as unknown as NoteView).file?.path).toBe('Welcome.md');
    expect(workspace.getLayout().floating).toBeUndefined();
    await workspace.saveLayout();
    expect(fake.writes).toEqual([LAYOUT_PATH]);
    expect(fake.disk.get('.obsidian/workspace.json')).toBe(JSON.stringify(desktop));
  });

  it('carries a floating value of the mobile file through and replaces a layout on changeLayout', async () => {
    const layout = {
      main: { id: 'aaaaaaaaaaaaaaa0', type: 'split', direction: 'vertical', children: [{ id: 'aaaaaaaaaaaaaaa1', type: 'tabs', children: [{ id: 'aaaaaaaaaaaaaaa2', type: 'leaf', state: { type: 'note', state: { file: 'Welcome.md' }, title: 'Welcome' } }] }] },
      floating: { keep: 'me' },
    };
    const fake = await boot({ layout });
    const { workspace } = fake;
    expect(workspace.getLayout().floating).toEqual({ keep: 'me' });
    const old = workspace.activeLeaf as WorkspaceLeaf;
    const events: string[] = [];
    workspace.on('layout-change', () => events.push('layout-change'));
    workspace.on('active-leaf-change', (leaf) => events.push(`active ${(leaf as WorkspaceLeaf).id}`));
    await workspace.changeLayout({
      main: { type: 'split', children: [{ type: 'tabs', children: [{ id: 'dddddddddddddd01', type: 'leaf', state: { type: 'note', state: { file: 'Notes/Other.md' } } }] }] },
    });
    await sleep(40);
    expect(old.parent).toBeNull();
    expect(workspace.activeLeaf?.id).toBe('dddddddddddddd01');
    expect(workspace.containerEl.querySelectorAll('.workspace-split.mod-root')).toHaveLength(1);
    expect(events).toEqual(['active dddddddddddddd01', 'layout-change']);
  });

  it('opens the most recent file when the file has no main area', async () => {
    const fake = await boot({ layout: { lastOpenFiles: ['Notes/Other.md', 'Welcome.md'] } });
    expect((fake.workspace.activeLeaf?.view as unknown as NoteView).file?.path).toBe('Notes/Other.md');
  });
});
