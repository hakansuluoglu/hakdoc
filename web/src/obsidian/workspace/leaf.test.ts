// Leaves and the view base classes: header DOM, view state, navigation history, files, saving,
// closing, pinning and linking.
import type * as O from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerBuiltins } from './builtins';
import { EmptyView } from './empty-view';
import { WorkspaceLeaf } from './leaf';
import { bootLayout, createFakeApp, NoteView, registerNoteView, sleep, type FakeApp } from './testing';
import { FakeMenu } from './testing-ui';
import { fileLoadUnderWay, ItemView, type FileView } from './views';

vi.mock('../ui/menu', async () => {
  const ui = await import('./testing-ui');
  return { Menu: ui.FakeMenu, MenuItem: ui.FakeMenuItem, MenuSeparator: class {} };
});
vi.mock('../ui/notice', async () => {
  const ui = await import('./testing-ui');
  return { Notice: ui.FakeNotice };
});

class ProbeView extends ItemView {
  log: string[] = [];
  state: Record<string, unknown> = {};

  getViewType(): string {
    return 'probe';
  }

  getDisplayText(): string {
    return 'Probe';
  }

  // Every hook goes through `super`, as plugin views do.
  onload(): void {
    super.onload();
    this.log.push('onload');
  }

  protected async onOpen(): Promise<void> {
    await super.onOpen();
    this.log.push('onOpen');
  }

  protected async onClose(): Promise<void> {
    await super.onClose();
    this.log.push('onClose');
  }

  onunload(): void {
    super.onunload();
    this.log.push('onunload');
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), ...this.state };
  }

  async setState(state: unknown, result: O.ViewStateResult): Promise<void> {
    this.state = state as Record<string, unknown>;
    await super.setState(state, result);
  }

  onResize(): void {
    super.onResize();
    this.log.push('onResize');
  }

  onPaneMenu(menu: O.Menu, source: string): void {
    super.onPaneMenu(menu, source);
    menu.addItem((item) => item.setTitle(`Probe item (${source})`));
  }
}

async function boot(files: Record<string, string> = { 'Welcome.md': 'hello', 'Notes/Other.md': 'other', 'pic.png': '' }): Promise<FakeApp> {
  const fake = createFakeApp({ files });
  registerBuiltins(fake.app);
  registerNoteView(fake.app);
  fake.app.viewRegistry.registerView('probe', (leaf) => new ProbeView(leaf) as unknown as O.View);
  await bootLayout(fake);
  return fake;
}

function record(fake: FakeApp): string[] {
  const events: string[] = [];
  fake.workspace.on('active-leaf-change', (leaf) => events.push(`leaf ${(leaf as WorkspaceLeaf | null)?.view.getViewType() ?? 'null'}`));
  fake.workspace.on('file-open', (file) => events.push(`file ${file?.path ?? 'null'}`));
  return events;
}

beforeEach(() => {
  FakeMenu.shown = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ItemView', () => {
  it('builds the header and the content as children 0 and 1, with the documented tree', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(true);
    await leaf.setViewState({ type: 'probe' });
    const view = leaf.view as unknown as ProbeView;
    expect(view.containerEl.className).toBe('workspace-leaf-content');
    expect(view.containerEl.getAttribute('data-type')).toBe('probe');
    expect(view.containerEl.parentElement).toBe(leaf.containerEl);
    expect(view.containerEl.children[0]).toBe(view.headerEl);
    expect(view.containerEl.children[1]).toBe(view.contentEl);
    expect(view.headerEl.className).toBe('view-header');
    expect(view.contentEl.className).toBe('view-content');

    const left = view.headerEl.children[0] as HTMLElement;
    expect(left.className).toBe('view-header-left');
    expect(left.children[0]).toBe(view.leftSidebarToggleEl);
    expect(view.leftSidebarToggleEl.tagName).toBe('BUTTON');
    expect(view.leftSidebarToggleEl.className).toBe('view-action clickable-icon mod-left-split-toggle mod-raised sidebar-toggle-button mod-primary mod-left');
    expect(left.children[1]?.className).toBe('view-header-nav-buttons');
    expect([...(left.children[1] as HTMLElement).children]).toEqual([view.backButtonEl, view.forwardButtonEl]);
    expect(view.backButtonEl.getAttribute('aria-disabled')).toBe('true');

    expect(view.headerEl.children[1]).toBe(view.titleContainerEl);
    expect(view.titleContainerEl.classList.contains('view-header-title-container')).toBe(true);
    expect([...view.titleContainerEl.children]).toEqual([view.titleParentEl, view.titleEl]);
    expect(view.titleEl.className).toBe('view-header-title');
    expect(view.titleEl.getAttribute('tabindex')).toBe('-1');
    expect(view.titleEl.textContent).toBe('Probe');

    expect(view.headerEl.children[2]).toBe(view.actionsEl);
    expect(view.actionsEl.className).toBe('view-actions mod-raised');
    expect(view.actionsEl.lastElementChild).toBe(view.moreOptionsButtonEl);
    for (const el of [view.leftSidebarToggleEl, view.backButtonEl, view.forwardButtonEl, view.moreOptionsButtonEl]) {
      expect(el.getAttribute('aria-label')).toBeTruthy();
    }
  });

  it('addAction puts its button first in the actions and returns it', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(true);
    await leaf.setViewState({ type: 'probe' });
    const view = leaf.view as unknown as ProbeView;
    const clicked = vi.fn();
    const first = view.addAction('lucide-star', 'Star', clicked);
    const second = view.addAction('lucide-heart', 'Heart', () => undefined);
    expect(view.actionsEl.children[0]).toBe(second);
    expect(view.actionsEl.children[1]).toBe(first);
    expect(first.className).toBe('clickable-icon view-action');
    expect(first.getAttribute('aria-label')).toBe('Star');
    first.click();
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it('runs the lifecycle in order and lets every hook call super', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(true);
    await leaf.setViewState({ type: 'probe', state: { a: 1 } });
    const view = leaf.view as unknown as ProbeView;
    expect(view.log).toEqual(['onload', 'onOpen']);
    expect(view.getState()).toEqual({ a: 1 });
    expect(view.getEphemeralState()).toEqual({});
    expect(view.getIcon()).toBe('lucide-file');
    leaf.detach();
    await sleep(0);
    expect(view.log).toEqual(['onload', 'onOpen', 'onClose', 'onunload']);
    expect(view.containerEl.isConnected).toBe(false);
  });

  it('opens the pane menu with the view items, then pin and close', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(true);
    await leaf.setViewState({ type: 'probe', active: true });
    (leaf.view as unknown as ProbeView).moreOptionsButtonEl.click();
    const menu = FakeMenu.last() as FakeMenu;
    expect(menu.items.map((item) => item.title)).toEqual(['Probe item (more-options)', 'Pin', 'Split right', 'Split down', 'Close', 'Close others']);
    menu.click('Pin');
    expect(leaf.pinned).toBe(true);
    leaf.tabHeaderEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect((FakeMenu.last() as FakeMenu).items.map((item) => item.title).slice(0, 2)).toEqual(['Probe item (tab-header)', 'Unpin']);
  });

  it('pushes the view scope while its leaf is active', async () => {
    const fake = await boot();
    const { workspace, app } = fake;
    const first = workspace.activeLeaf as WorkspaceLeaf;
    const leaf = workspace.getLeaf(true);
    await leaf.setViewState({ type: 'probe' });
    const { Scope } = await import('../base/keymap');
    const scope = new Scope(app.scope);
    leaf.view.scope = scope;
    workspace.setActiveLeaf(leaf);
    expect((app.keymap as unknown as { scope: unknown }).scope).toBe(scope);
    workspace.setActiveLeaf(first);
    expect((app.keymap as unknown as { scope: unknown }).scope).toBe(app.scope);
  });
});

describe('WorkspaceLeaf', () => {
  it('starts as an empty tab with a 16-hex id and a complete tab header', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(true);
    expect(leaf.id).toMatch(/^[0-9a-f]{16}$/);
    expect(leaf.view).toBeInstanceOf(EmptyView);
    expect(leaf.getViewState()).toEqual({ type: 'empty', state: {}, icon: 'lucide-file', title: 'New tab' });
    expect(leaf.containerEl.className).toContain('workspace-leaf');
    expect(leaf.containerEl.firstElementChild?.tagName).toBe('HR');
    const header = leaf.tabHeaderEl;
    expect(header.className).toContain('workspace-tab-header tappable');
    expect(header.getAttribute('draggable')).toBe('true');
    expect(header.getAttribute('data-type')).toBe('empty');
    expect(header.getAttribute('aria-label')).toBe('New tab');
    expect(header.getAttribute('data-tooltip-delay')).toBe('300');
    const inner = header.firstElementChild as HTMLElement;
    expect([...inner.children].map((el) => el.className)).toEqual([
      'workspace-tab-header-inner-icon',
      'workspace-tab-header-inner-title',
      'workspace-tab-header-status-container',
      'workspace-tab-header-inner-close-button',
    ]);
    expect(leaf.tabHeaderCloseEl.getAttribute('aria-label')).toBe('Close');
  });

  it('shows the actions of the empty tab for the commands that exist', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(true);
    const view = leaf.view as unknown as EmptyView;
    const actions = [...view.contentEl.querySelectorAll<HTMLElement>('.empty-state-action')];
    // Only `workspace:close` is registered here; the file explorer and the switcher are other owners'.
    expect(actions.map((el) => el.getAttribute('aria-label'))).toEqual(['Close']);
    expect(actions[0]?.getAttribute('role')).toBe('button');
    expect(actions[0]?.getAttribute('tabindex')).toBe('0');
    fake.workspace.setActiveLeaf(leaf);
    actions[0]?.click();
    expect(fake.executed).toContain('workspace:close');
    expect(leaf.parent).toBeNull();
  });

  it('opens a file by extension, makes the leaf active and reports the file', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const events = record(fake);
    const leaf = workspace.getLeaf(false);
    await leaf.openFile(fake.file('Welcome.md'));
    await sleep(5);
    expect(leaf.view).toBeInstanceOf(NoteView);
    expect(leaf.getViewState()).toEqual({ type: 'note', state: { file: 'Welcome.md' }, icon: 'lucide-file', title: 'Welcome' });
    expect(workspace.getActiveFile()?.path).toBe('Welcome.md');
    expect(workspace.getActiveViewOfType(NoteView as unknown as O.Constructor<O.TextFileView>)).toBe(leaf.view);
    expect(leaf.tabHeaderEl.getAttribute('aria-label')).toBe('Welcome');
    expect(leaf.tabHeaderEl.getAttribute('data-type')).toBe('note');
    expect(events).toEqual(['leaf note', 'file Welcome.md']);
    expect(workspace.getLastOpenFiles()).toEqual(['Welcome.md']);

    // Another file in the same leaf: the view is reused, only file-open fires.
    const view = leaf.view;
    await leaf.openFile(fake.file('Notes/Other.md'));
    await sleep(5);
    expect(leaf.view).toBe(view);
    expect(events).toEqual(['leaf note', 'file Welcome.md', 'file Notes/Other.md']);
    expect((view as unknown as NoteView).text).toBe('other');
    expect((view as unknown as NoteView).titleParentEl.textContent).toBe('Notes/');
    expect((view as unknown as NoteView).titleEl.getAttribute('contenteditable')).toBe('true');
  });

  it('keeps a navigation history per leaf and drives the header buttons', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(false);
    await leaf.openFile(fake.file('Welcome.md'), { eState: { scroll: 3 } });
    const view = leaf.view as unknown as NoteView;
    expect(leaf.history.canGoBack()).toBe(false);
    view.eState = { scroll: 9 };
    await leaf.openFile(fake.file('Notes/Other.md'));
    expect(leaf.history.backHistory).toEqual([{ state: { type: 'note', state: { file: 'Welcome.md' } }, eState: { scroll: 9 } }]);
    expect(view.backButtonEl.getAttribute('aria-disabled')).toBe('false');
    expect(view.forwardButtonEl.getAttribute('aria-disabled')).toBe('true');

    view.backButtonEl.click();
    await sleep(5);
    expect(view.file?.path).toBe('Welcome.md');
    expect(view.eState).toEqual({ scroll: 9 });
    expect(leaf.history.canGoBack()).toBe(false);
    expect(leaf.history.canGoForward()).toBe(true);
    expect(view.forwardButtonEl.getAttribute('aria-disabled')).toBe('false');

    await leaf.history.forward();
    expect(view.file?.path).toBe('Notes/Other.md');
    // A new navigation drops what was ahead.
    await leaf.history.back();
    await leaf.openFile(fake.file('pic.png'));
    expect(leaf.view.getViewType()).toBe('image');
    expect(leaf.history.forwardHistory).toEqual([]);
    expect(leaf.history.backHistory.map((entry) => entry.state.state?.file)).toEqual(['Welcome.md']);
  });

  it('turns the tab into an empty one when the file of a restored view is gone', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(true);
    await leaf.setViewState({ type: 'note', state: { file: 'Missing.md' } });
    expect(leaf.view).toBeInstanceOf(EmptyView);
    expect(leaf.history.backHistory).toEqual([]);
  });

  it('keeps the file when a view is handed a partial state without a file key', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(false);
    await leaf.openFile(fake.file('Welcome.md'));
    const view = leaf.view as unknown as NoteView;
    await view.setState({ mode: 'preview' }, { history: false });
    expect(view.file?.path).toBe('Welcome.md');
    await leaf.setViewState({ type: 'note', state: { mode: 'source' } });
    expect(view.file?.path).toBe('Welcome.md');
    expect(leaf.view).toBe(view);
  });

  it('follows a rename and closes on delete', async () => {
    const fake = await boot();
    const { workspace, app } = fake;
    const leaf = workspace.getLeaf(false);
    await leaf.openFile(fake.file('Welcome.md'));
    await app.fileManager.renameFile(fake.file('Welcome.md'), 'Renamed.md');
    expect(leaf.getDisplayText()).toBe('Renamed');
    expect(leaf.tabHeaderEl.getAttribute('aria-label')).toBe('Renamed');
    expect(leaf.getViewState().state).toEqual({ file: 'Renamed.md' });
    expect(workspace.getLastOpenFiles()).toEqual(['Renamed.md']);

    (app.vault as unknown as { remove(file: O.TFile): void }).remove(fake.file('Renamed.md'));
    expect(leaf.parent).toBeNull();
    // The main area never runs out of tabs.
    expect(workspace.activeLeaf?.view).toBeInstanceOf(EmptyView);
    expect(workspace.getLastOpenFiles()).toEqual([]);
  });

  it('renames the file from the header title', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(false);
    await leaf.openFile(fake.file('Notes/Other.md'));
    const view = leaf.view as unknown as NoteView;
    view.titleEl.textContent = 'Changed';
    view.titleEl.dispatchEvent(new FocusEvent('blur'));
    await sleep(0);
    expect(view.file?.path).toBe('Notes/Changed.md');
    // A name with a path separator is refused and the title snaps back.
    view.titleEl.textContent = 'a/b';
    view.titleEl.dispatchEvent(new FocusEvent('blur'));
    await sleep(0);
    expect(view.file?.path).toBe('Notes/Changed.md');
    expect(view.titleEl.textContent).toBe('Changed');
  });

  it('closes through detach: view closed, neighbour active, last tab replaced by an empty one', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const first = workspace.activeLeaf as WorkspaceLeaf;
    const second = workspace.getLeaf(true);
    await second.setViewState({ type: 'probe', active: true });
    const view = second.view as unknown as ProbeView;
    const detach = vi.spyOn(WorkspaceLeaf.prototype, 'detach');
    second.tabHeaderCloseEl.click();
    expect(detach).toHaveBeenCalledTimes(1);
    await sleep(0);
    expect(view.log).toContain('onClose');
    expect(second.parent).toBeNull();
    expect(second.tabHeaderEl.isConnected).toBe(false);
    expect(workspace.activeLeaf).toBe(first);

    first.detach();
    expect(workspace.getRootTabGroups()).toHaveLength(1);
    expect(workspace.getRootTabGroups()[0]?.children).toHaveLength(1);
    expect(workspace.activeLeaf).not.toBe(first);
    expect(workspace.activeLeaf?.view).toBeInstanceOf(EmptyView);
    detach.mockRestore();
  });

  it('pins: event, status icon, skipped by getLeaf(false) and by a middle click', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const leaf = workspace.activeLeaf as WorkspaceLeaf;
    const pinned: boolean[] = [];
    leaf.on('pinned-change', (value) => pinned.push(value));
    leaf.setPinned(true);
    leaf.setPinned(true);
    expect(pinned).toEqual([true]);
    expect(leaf.tabHeaderStatusContainerEl.querySelector('.workspace-tab-header-status-icon.mod-pinned')?.getAttribute('aria-label')).toBe('Pinned');
    expect(leaf.getViewState().pinned).toBe(true);
    const other = workspace.getLeaf(false);
    expect(other).not.toBe(leaf);
    leaf.tabHeaderEl.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }));
    expect(leaf.parent).not.toBeNull();
    leaf.togglePinned();
    expect(pinned).toEqual([true, false]);
    expect(leaf.tabHeaderStatusContainerEl.childElementCount).toBe(0);
  });

  it('links leaves into a group and keeps linked file views on the same file', async () => {
    const fake = await boot();
    const { workspace } = fake;
    const a = workspace.getLeaf(false);
    await a.openFile(fake.file('Welcome.md'));
    const b = workspace.getLeaf('split');
    await b.openFile(fake.file('Welcome.md'), { active: false });
    const groups: string[] = [];
    b.on('group-change', (group) => groups.push(group));
    b.setGroupMember(a);
    expect(a.group).toMatch(/^[0-9a-f]{16}$/);
    expect(b.group).toBe(a.group);
    expect(groups).toEqual([a.group]);
    expect(workspace.getGroupLeaves(a.group as string)).toEqual([a, b]);

    await a.openFile(fake.file('Notes/Other.md'));
    await sleep(5);
    expect((b.view as unknown as NoteView).file?.path).toBe('Notes/Other.md');
    b.setGroupMember(null as unknown as O.WorkspaceLeaf);
    expect(b.group).toBeNull();
    expect(b.serialize().group).toBeUndefined();
    expect(a.serialize().group).toBe(a.group);
  });

  it('rebuildView makes a new view with the same state and no history entry', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(false);
    await leaf.openFile(fake.file('Welcome.md'));
    const before = leaf.view;
    await leaf.rebuildView();
    expect(leaf.view).not.toBe(before);
    expect(leaf.view).toBeInstanceOf(NoteView);
    expect((leaf.view as unknown as NoteView).file?.path).toBe('Welcome.md');
    expect(leaf.history.backHistory).toEqual([]);
  });

  it('a later setViewState wins over an earlier one that is still opening', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(true);
    const slow = leaf.setViewState({ type: 'probe', state: { n: 1 } });
    const fast = leaf.setViewState({ type: 'note', state: { file: 'Welcome.md' } });
    await Promise.all([slow, fast]);
    expect(leaf.view).toBeInstanceOf(NoteView);
    expect(leaf.containerEl.querySelectorAll('.workspace-leaf-content')).toHaveLength(1);
  });

  it('keeps the tab when a view constructor throws', async () => {
    const fake = await boot();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fake.app.viewRegistry.registerView('broken', () => {
      throw new Error('constructor failed');
    });
    const leaf = fake.workspace.getLeaf(true);
    await leaf.setViewState({ type: 'broken', state: { keep: true } });
    expect(leaf.view.getViewType()).toBe('broken');
    expect(leaf.getViewState().state).toEqual({ keep: true });
    error.mockRestore();
  });
});

describe('TextFileView', () => {
  it('saves two seconds after the last requestSave, once', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(false);
    await leaf.openFile(fake.file('Welcome.md'));
    const view = leaf.view as unknown as NoteView;
    fake.writes.length = 0;
    vi.useFakeTimers();
    view.text = 'hello!';
    view.requestSave();
    vi.advanceTimersByTime(1500);
    view.text = 'hello!!';
    view.requestSave();
    vi.advanceTimersByTime(1900);
    expect(fake.writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(fake.writes).toEqual(['Welcome.md']);
    expect(fake.disk.get('Welcome.md')).toBe('hello!!');
    expect(view.data).toBe('hello!!');
    // Nothing changed since: no second write.
    await view.save();
    expect(fake.writes).toEqual(['Welcome.md']);
  });

  it('tells that a file is still being read: the view names the new file before it holds its text', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(false);
    await leaf.openFile(fake.file('Welcome.md'));
    const view = leaf.view as unknown as NoteView;
    expect(fileLoadUnderWay(view as unknown as FileView)).toBeNull();
    // The next file's text arrives late, as over a slow connection.
    let release: () => void = () => {};
    const read = fake.app.vault.read.bind(fake.app.vault);
    fake.app.vault.read = async (file: O.TFile) => {
      await new Promise<void>((resolve) => (release = resolve));
      return read(file);
    };
    const opening = leaf.openFile(fake.file('Notes/Other.md'));
    await sleep(0);
    // This is the moment a side pane must not read the view: new name, old text.
    expect(view.file?.path).toBe('Notes/Other.md');
    expect(view.text).not.toBe('other');
    const load = fileLoadUnderWay(view as unknown as FileView);
    expect(load).not.toBeNull();
    release();
    await load;
    expect(view.text).toBe('other');
    await opening;
    expect(fileLoadUnderWay(view as unknown as FileView)).toBeNull();
  });

  it('keeps telling so when a switch that was overtaken reads its file last', async () => {
    const fake = await boot({ 'Welcome.md': 'hello', 'Notes/Other.md': 'other', 'Notes/Third.md': 'third' });
    const leaf = fake.workspace.getLeaf(false);
    await leaf.openFile(fake.file('Welcome.md'));
    const view = leaf.view as unknown as NoteView;
    // The first note has unsaved text and its write is slow, so the first switch waits on it.
    view.text = 'edited';
    view.requestSave();
    let releaseWrite: () => void = () => {};
    const modify = fake.app.vault.modify.bind(fake.app.vault);
    fake.app.vault.modify = async (file: O.TFile, data: string) => {
      await new Promise<void>((resolve) => (releaseWrite = resolve));
      return modify(file, data);
    };
    let releaseRead: () => void = () => {};
    const read = fake.app.vault.read.bind(fake.app.vault);
    fake.app.vault.read = async (file: O.TFile) => {
      if (file.path === 'Notes/Other.md') await new Promise<void>((resolve) => (releaseRead = resolve));
      return read(file);
    };
    const first = view.loadFile(fake.file('Notes/Other.md') as unknown as O.TFile);
    await sleep(0);
    // A second switch overtakes it and ends first.
    await view.loadFile(fake.file('Notes/Third.md') as unknown as O.TFile);
    expect(view.text).toBe('third');
    expect(fileLoadUnderWay(view as unknown as FileView)).toBeNull();
    // Now the first switch gets on: it names its file and reads it; that is under way again.
    releaseWrite();
    await sleep(10);
    expect(view.file?.path).toBe('Notes/Other.md');
    expect(view.text).not.toBe('other');
    const load = fileLoadUnderWay(view as unknown as FileView);
    expect(load).not.toBeNull();
    releaseRead();
    await load;
    expect(view.text).toBe('other');
    await first;
    expect(fileLoadUnderWay(view as unknown as FileView)).toBeNull();
  });

  it('is not replaced by a plugin view that has a member with the name of an internal helper', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(false);
    await leaf.openFile(fake.file('Welcome.md'));
    const view = leaf.view as unknown as NoteView & { swapFile?: () => void };
    let called = 0;
    view.swapFile = () => void (called += 1);
    await view.loadFile(fake.file('Notes/Other.md') as unknown as O.TFile);
    expect(called).toBe(0);
    expect(view.text).toBe('other');
  });

  it('writes pending changes when the file is unloaded and loads the next one', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(false);
    await leaf.openFile(fake.file('Welcome.md'));
    const view = leaf.view as unknown as NoteView;
    view.text = 'edited';
    view.requestSave();
    await leaf.openFile(fake.file('Notes/Other.md'));
    expect(fake.disk.get('Welcome.md')).toBe('edited');
    expect(view.text).toBe('other');
    view.text = 'closing';
    leaf.detach();
    await sleep(0);
    expect(fake.disk.get('Notes/Other.md')).toBe('closing');
  });

  it('never writes a cleared view back: detach twice, save(true) then close', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(false);
    await leaf.openFile(fake.file('Welcome.md'));
    const view = leaf.view as unknown as NoteView;
    view.text = 'typed';
    leaf.detach();
    leaf.detach();
    await sleep(0);
    await view.close();
    await view.save();
    expect(fake.disk.get('Welcome.md')).toBe('typed');
    expect(fake.writes.filter((path) => path === 'Welcome.md')).toHaveLength(1);

    const other = fake.workspace.getLeaf(true);
    await other.openFile(fake.file('Notes/Other.md'));
    const otherView = other.view as unknown as NoteView;
    otherView.text = 'kept';
    await otherView.save(true);
    expect(otherView.text).toBe('');
    other.detach();
    await sleep(0);
    expect(fake.disk.get('Notes/Other.md')).toBe('kept');
  });

  it('keeps unsaved text when the file changes outside, and writes it with the next save', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(false);
    await leaf.openFile(fake.file('Welcome.md'));
    const view = leaf.view as unknown as NoteView;
    view.text = 'my unsaved words';
    await fake.app.vault.modify(fake.file('Welcome.md'), 'someone else');
    await sleep(0);
    expect(view.text).toBe('my unsaved words');
    await view.save();
    expect(fake.disk.get('Welcome.md')).toBe('my unsaved words');
  });

  it('does not save into a file that was deleted under unsaved text', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(false);
    await leaf.openFile(fake.file('Welcome.md'));
    const view = leaf.view as unknown as NoteView;
    view.text = 'never to be written';
    view.requestSave();
    fake.writes.length = 0;
    (fake.app.vault as unknown as { remove(file: O.TFile): void }).remove(fake.file('Welcome.md'));
    await sleep(0);
    expect(leaf.parent).toBeNull();
    expect(fake.writes).toEqual([]);
    expect(fake.disk.has('Welcome.md')).toBe(false);
  });

  it('shows text changed from outside without clearing the view', async () => {
    const fake = await boot();
    const leaf = fake.workspace.getLeaf(false);
    await leaf.openFile(fake.file('Welcome.md'));
    const view = leaf.view as unknown as NoteView;
    const setViewData = vi.spyOn(view, 'setViewData');
    await fake.app.vault.modify(fake.file('Welcome.md'), 'from the agent');
    await sleep(0);
    expect(setViewData).toHaveBeenCalledWith('from the agent', false);
    expect(view.text).toBe('from the agent');
    // Its own save comes back as a modify event and must not reset the view.
    setViewData.mockClear();
    view.text = 'mine';
    await view.save();
    await sleep(0);
    expect(setViewData).not.toHaveBeenCalled();
  });
});
