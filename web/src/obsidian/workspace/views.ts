// The view base classes plugins extend. Header tree: design/compat/dom-and-css.md §3.4 and §9,
// element-to-property mapping: seams Decision 22.
import type * as O from 'obsidian';
import { Component } from '../base/component';
import { debounce } from '../base/util';
import { setIcon } from '../icons/icons';
import { anyPhase, asInternal } from '../internal';
import { isConflict } from '../vault/errors';
import { TFile } from '../vault/files';
import type * as I from './internal';
import type { WorkspaceLeaf } from './leaf';
import { t } from './strings';

export abstract class View extends Component implements Pick<O.View, keyof O.View> {
  app: O.App;
  icon: O.IconName;
  navigation: boolean;
  leaf: O.WorkspaceLeaf;
  containerEl: HTMLElement;
  scope: O.Scope | null;

  constructor(leaf: O.WorkspaceLeaf) {
    super();
    this.leaf = leaf;
    this.app = (leaf as unknown as { app: O.App })?.app;
    this.icon = 'lucide-file';
    this.navigation = false;
    this.scope = null;
    this.containerEl = createDiv('workspace-leaf-content');
    // Read before the subclass constructor has run: a type kept in an instance field is still
    // undefined here, which is how a deferred placeholder gets `data-type="undefined"` (DC §3.4).
    let type: unknown;
    try {
      type = this.getViewType();
    } catch {
      type = undefined;
    }
    this.containerEl.setAttribute('data-type', String(type));
  }

  // Lifecycle hooks are no-ops: plugins reach them through `super`.
  protected async onOpen(): Promise<void> {}

  protected async onClose(): Promise<void> {}

  abstract getViewType(): string;

  getState(): Record<string, unknown> {
    return {};
  }

  async setState(_state: unknown, _result: O.ViewStateResult): Promise<void> {}

  getEphemeralState(): Record<string, unknown> {
    return {};
  }

  setEphemeralState(_state: unknown): void {}

  getIcon(): O.IconName {
    return this.icon;
  }

  onResize(): void {}

  abstract getDisplayText(): string;

  onPaneMenu(_menu: O.Menu, _source: 'more-options' | 'tab-header' | string): void {}

  /** Not in the typings. Mounts the view in its leaf, loads the component, then awaits `onOpen`. */
  async open(parentEl: HTMLElement): Promise<void> {
    closedViews.delete(this);
    parentEl.appendChild(this.containerEl);
    this.load();
    await this.onOpen();
  }

  /** Not in the typings. Awaits `onClose`, unloads the component and removes the element. Runs once per `open`. */
  async close(): Promise<void> {
    if (closedViews.has(this)) return;
    closedViews.add(this);
    try {
      await this.onClose();
    } finally {
      this.unload();
      this.containerEl.detach();
    }
  }
}

// A second `close()` (a leaf detached twice, a view closed while its leaf is replaced) must not run
// the close hooks again: a text view would save its already cleared content.
const closedViews = new WeakSet<View>();

/** The leaf as host code sees it. */
function leafOf(view: View): WorkspaceLeaf {
  return view.leaf as unknown as WorkspaceLeaf;
}

function iconButton(parent: HTMLElement, cls: string[], icon: string, label: string): HTMLElement {
  const button = parent.createEl('button', { cls, attr: { 'aria-label': label, type: 'button' } });
  setIcon(button, icon);
  return button;
}

export abstract class ItemView extends View implements Pick<O.ItemView, keyof O.ItemView>, I.ItemViewHeader {
  contentEl: HTMLElement;
  headerEl: HTMLElement;
  titleContainerEl: HTMLElement;
  titleParentEl: HTMLElement;
  titleEl: HTMLElement;
  actionsEl: HTMLElement;
  backButtonEl: HTMLElement;
  forwardButtonEl: HTMLElement;
  moreOptionsButtonEl: HTMLElement;
  leftSidebarToggleEl: HTMLElement;

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.navigation = true;

    // `.view-header` and `.view-content` are children 0 and 1: plugins index `containerEl.children[1]`.
    this.headerEl = this.containerEl.createDiv('view-header');
    const leftEl = this.headerEl.createDiv('view-header-left');
    this.leftSidebarToggleEl = iconButton(
      leftEl,
      ['view-action', 'clickable-icon', 'mod-left-split-toggle', 'mod-raised', 'sidebar-toggle-button', 'mod-primary', 'mod-left'],
      'sidebar-left',
      t('sidebar.toggle-left'),
    );
    this.leftSidebarToggleEl.addEventListener('click', () => anyPhase(this.app.workspace).leftSplit?.toggle());

    const navEl = leftEl.createDiv('view-header-nav-buttons');
    this.backButtonEl = iconButton(navEl, ['clickable-icon'], 'lucide-arrow-left', t('nav.back'));
    this.forwardButtonEl = iconButton(navEl, ['clickable-icon'], 'lucide-arrow-right', t('nav.forward'));
    this.backButtonEl.setAttribute('aria-disabled', 'true');
    this.forwardButtonEl.setAttribute('aria-disabled', 'true');
    this.backButtonEl.addEventListener('click', () => void leafOf(this).history?.back());
    this.forwardButtonEl.addEventListener('click', () => void leafOf(this).history?.forward());

    this.titleContainerEl = this.headerEl.createDiv({ cls: ['view-header-title-container', 'mod-fade', 'mod-at-start', 'mod-at-end'] });
    this.titleParentEl = this.titleContainerEl.createDiv('view-header-title-parent');
    this.titleEl = this.titleContainerEl.createDiv({ cls: 'view-header-title', attr: { tabindex: '-1' } });

    this.actionsEl = this.headerEl.createDiv({ cls: ['view-actions', 'mod-raised'] });
    this.moreOptionsButtonEl = iconButton(this.actionsEl, ['clickable-icon', 'view-action'], 'lucide-more-vertical', t('view.more-options'));
    this.moreOptionsButtonEl.addEventListener('click', (evt) => leafOf(this).openPaneMenu?.(evt, 'more-options'));

    this.contentEl = this.containerEl.createDiv('view-content');
  }

  /** The button goes in as the first child of `.view-actions` (DC §3.4). */
  addAction(icon: O.IconName, title: string, callback: (evt: MouseEvent) => any): HTMLElement {
    const button = createEl('button', { cls: ['clickable-icon', 'view-action'], attr: { 'aria-label': title, type: 'button' } });
    setIcon(button, icon);
    button.addEventListener('click', (evt) => {
      callback(evt);
    });
    this.actionsEl.prepend(button);
    return button;
  }
}

export abstract class FileView extends ItemView implements Pick<O.FileView, keyof O.FileView> {
  allowNoFile: boolean;
  file: O.TFile | null;
  declare navigation: boolean;

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.allowNoFile = false;
    this.file = null;
    this.navigation = true;
    this.titleEl.addEventListener('keydown', (evt) => onTitleKey(this, evt));
    this.titleEl.addEventListener('blur', () => void commitTitle(this));
  }

  getDisplayText(): string {
    return this.file ? this.file.basename : t('view.no-file');
  }

  onload(): void {
    const vault = this.app?.vault;
    if (!vault || typeof vault.on !== 'function') return;
    this.registerEvent(
      vault.on('rename', (file) => {
        if (file === this.file) void this.onRename(file as O.TFile);
      }),
    );
    this.registerEvent(
      vault.on('delete', (file) => {
        if (file !== this.file) return;
        // Nothing may be written back into a file that is gone, unsaved text included.
        forgetSavedText(this);
        // The tab of a deleted file closes; the root always keeps one tab, an empty one if need be.
        this.leaf.detach();
      }),
    );
  }

  getState(): Record<string, unknown> {
    const state = super.getState();
    state.file = this.file ? this.file.path : null;
    return state;
  }

  async setState(state: any, result: O.ViewStateResult): Promise<void> {
    // A state without a `file` key is a partial update (a plugin changing a mode, say): the file stays.
    if (state && typeof state === 'object' && 'file' in state) {
      const path: unknown = state.file;
      let file: O.TAbstractFile | null = null;
      if (path instanceof TFile) file = path;
      else if (typeof path === 'string') file = this.app.vault.getAbstractFileByPath(path);
      if (file instanceof TFile) {
        if (file !== this.file) {
          await this.loadFile(file);
          if (result) result.history = true;
        }
      } else if (this.file) {
        const old = this.file;
        this.file = null;
        await this.onUnloadFile(old);
      }
    }
    await super.setState(state, result);
  }

  /** Not in the typings. Swaps the file: unload hook for the old one, load hook for the new one. */
  async loadFile(file: O.TFile): Promise<void> {
    await swapFile(this, file);
  }

  async onLoadFile(_file: O.TFile): Promise<void> {}

  async onUnloadFile(_file: O.TFile): Promise<void> {}

  async onRename(_file: O.TFile): Promise<void> {
    const leaf = leafOf(this);
    leaf.updateHeader?.();
    asInternal(this.app).workspace.requestSaveLayout();
  }

  canAcceptExtension(_extension: string): boolean {
    return false;
  }

  onPaneMenu(menu: O.Menu, source: 'more-options' | 'tab-header' | string): void {
    super.onPaneMenu(menu, source);
    // Plugins add their file actions here (Templater, Kanban listen to `file-menu`).
    if (this.file) this.app.workspace.trigger('file-menu', menu, this.file, source, this.leaf);
  }

  async close(): Promise<void> {
    const file = this.file;
    try {
      if (file) await this.onUnloadFile(file);
    } finally {
      await super.close();
    }
  }
}

// Helpers below are module functions, not methods: a plugin subclass that happens to use the same
// name must not replace the host's behaviour.

function onTitleKey(view: FileView, evt: KeyboardEvent): void {
  if (evt.key === 'Enter') {
    evt.preventDefault();
    view.titleEl.blur();
  } else if (evt.key === 'Escape') {
    evt.preventDefault();
    if (view.file) view.titleEl.setText(view.file.basename);
    view.titleEl.blur();
  }
}

/** Renames the file to what the editable header title now says. */
async function commitTitle(view: FileView): Promise<void> {
  const file = view.file;
  if (!file || view.titleEl.getAttribute('contenteditable') !== 'true') return;
  const name = (view.titleEl.textContent ?? '').trim();
  if (!name || name === file.basename || /[\\/:]/.test(name)) {
    view.titleEl.setText(file.basename);
    return;
  }
  const folder = file.parent && file.parent.path !== '/' ? `${file.parent.path}/` : '';
  const newPath = `${folder}${name}${file.extension ? `.${file.extension}` : ''}`;
  try {
    await view.app.fileManager.renameFile(file, newPath);
  } catch (error) {
    console.error(error);
    view.titleEl.setText(file.basename);
  }
}

export abstract class EditableFileView extends FileView implements Pick<O.EditableFileView, keyof O.EditableFileView> {}

export abstract class TextFileView extends EditableFileView implements Pick<O.TextFileView, keyof O.TextFileView> {
  data: string;
  requestSave: () => void;

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.data = '';
    // Trailing debounce: every call pushes the save two seconds out.
    this.requestSave = debounce(() => void this.save().catch((error) => console.error(error)), 2000, true);
  }

  onload(): void {
    super.onload();
    const vault = this.app?.vault;
    if (!vault || typeof vault.on !== 'function') return;
    this.registerEvent(
      vault.on('modify', (file) => {
        if (file === this.file) void reloadIfChanged(this, file as O.TFile);
      }),
    );
  }

  async onUnloadFile(file: O.TFile): Promise<void> {
    await saveTextFile(this, file);
    this.clear();
    savedText.delete(this);
    storedText.delete(this);
  }

  async onLoadFile(file: O.TFile): Promise<void> {
    const data = await this.app.vault.read(file);
    // The view may have moved on to another file while the read was in flight.
    if (this.file !== file) return;
    this.data = data;
    savedText.set(this, data);
    storedText.set(this, data);
    this.setViewData(data, true);
  }

  async save(clear?: boolean): Promise<void> {
    if (this.file) await saveTextFile(this, this.file);
    if (clear) {
      this.clear();
      // The cleared view is the new baseline: the empty editor is not a change to write.
      if (savedText.has(this)) {
        const cleared = this.getViewData();
        savedText.set(this, cleared);
        storedText.set(this, cleared);
      }
    }
  }

  abstract getViewData(): string;
  abstract setViewData(data: string, clear: boolean): void;
  abstract clear(): void;
}

// What each loaded view's file is known to contain. A save is skipped when the view data equals it,
// and a `modify` event that brings the same text is the view's own write coming back. No entry means
// no file is loaded, and then nothing is ever written; `null` means loaded with unknown content (a
// subclass that replaced `onLoadFile`). Kept outside the instance so that no subclass field
// (editor/'s `lastSavedData`, a plugin's) can collide with it.
const savedText = new WeakMap<TextFileView, string | null>();

// The text the file is known to hold: what was read, or what a write that succeeded put there.
// `savedText` runs ahead of it while a write is under way, and falls back to it when that write fails.
const storedText = new WeakMap<TextFileView, string>();

// Counts the switches of each view to another file, so that a write that settles later can tell
// that the view has moved on since.
/**
 * The body of `loadFile` (a module function like the helpers below, so that a plugin subclass with
 * a member of the same name cannot replace it). The turn moves and the old file is let go
 * synchronously, as callers expect.
 */
async function swapFile(view: FileView, file: O.TFile): Promise<void> {
  nextTurn(view);
  const old = view.file;
  if (old) {
    view.file = null;
    await view.onUnloadFile(old);
  }
  view.file = file;
  // From here until the load hook ends the view names the file without holding its content. A
  // load that was overtaken while it let its old file go arrives here late and registers anew.
  let end: () => void = () => {};
  const ended = new Promise<void>((resolve) => (end = resolve));
  fileLoads.set(view, ended);
  try {
    await view.onLoadFile(file);
  } finally {
    if (fileLoads.get(view) === ended) fileLoads.delete(view);
    end();
  }
  markTextLoaded(view);
  leafOf(view).updateHeader?.();
}

const turns = new WeakMap<FileView, number>();

/** The file load each view has under way: from the moment the view is given a file until it holds its content. */
const fileLoads = new WeakMap<FileView, Promise<void>>();

/**
 * The load a view has under way, or `null`. Between being given a file and having read it, a view
 * already answers with the new file but still holds no text (or the previous note's): whoever
 * reads a view's content for a file waits for this first. The promise never rejects.
 */
export function fileLoadUnderWay(view: FileView): Promise<void> | null {
  return fileLoads.get(view) ?? null;
}

function turnOf(view: FileView): number {
  return turns.get(view) ?? 0;
}

function nextTurn(view: FileView): number {
  const turn = turnOf(view) + 1;
  turns.set(view, turn);
  return turn;
}

/** After `onLoadFile`: a text view whose own loader set no baseline still counts as loaded. */
function markTextLoaded(view: FileView): void {
  if (view instanceof TextFileView && !savedText.has(view)) savedText.set(view, null);
}

/** The view's file is gone: whatever the view holds must not be saved any more. */
function forgetSavedText(view: FileView): void {
  if (view instanceof TextFileView) {
    (view.requestSave as Partial<O.Debouncer<[], void>>).cancel?.();
    savedText.delete(view);
    storedText.delete(view);
  }
}

async function saveTextFile(view: TextFileView, file: O.TFile): Promise<void> {
  (view.requestSave as Partial<O.Debouncer<[], void>>).cancel?.();
  if (!savedText.has(view)) return;
  const data = view.getViewData();
  if (typeof data !== 'string') return;
  // Nothing new to write. A write may still be under way; switching to another note does not wait
  // for it, a reload does (`textWritesUnderWay`).
  if (data === savedText.get(view)) return;
  const turn = turnOf(view);
  view.data = data;
  savedText.set(view, data);
  ownWrite.set(view, data);
  const write: TextWrite = { path: file.path, done: view.app.vault.modify(file, data) };
  textWrites.add(write);
  try {
    await write.done;
    // Still the same file in the view: this is what it holds now.
    if (turn === turnOf(view) && view.file === file) storedText.set(view, data);
  } catch (error) {
    // Refused, or not even queued: the text is only in the view, and the next save must write it
    // again instead of taking it for saved, so the baseline goes back to what the file really holds
    // (`null`, unknown, for a view that loads its text itself). Only while the view still shows this
    // file: after a switch the baseline is another file's. Not after a conflict: the vault has brought
    // the file to the server's version, and writing again would overwrite the other side unseen.
    if (!isConflict(error) && turn === turnOf(view) && view.file === file && savedText.get(view) === data) {
      savedText.set(view, storedText.get(view) ?? null);
    }
    failedWrites.push({ seq: ++failedWriteSeq, file, error });
    if (failedWrites.length > FAILED_WRITES_KEPT) failedWrites.shift();
    throw error;
  } finally {
    textWrites.delete(write);
  }
}

/** A text view's write that has not settled yet. */
export interface TextWrite {
  /** The file being written. */
  path: string;
  /** Settles as the write does. */
  done: Promise<void>;
}

// Every write of a text view that is under way. Not kept per view: the view may have switched to
// another file, or closed, while the write of the file it showed before is still on its way.
const textWrites = new Set<TextWrite>();

/** A text view's write that failed. */
export interface FailedTextWrite {
  seq: number;
  /** The file it was for; its path follows a rename. */
  file: O.TFile;
  error: unknown;
}

// The last failed writes, each numbered. A write can fail between two looks at `textWrites`, with
// its rejection going only to whoever started it (a delayed save logs it), so a caller that must
// know takes the number before it starts and asks for what failed since.
const FAILED_WRITES_KEPT = 64;
const failedWrites: FailedTextWrite[] = [];
let failedWriteSeq = 0;

/** The number of the last failed text write; pass it to `textWritesFailedSince` later. */
export function textWriteFailureMark(): number {
  return failedWriteSeq;
}

/** The text writes that failed after `mark` was taken. */
export function textWritesFailedSince(mark: number): FailedTextWrite[] {
  return failedWrites.filter((failed) => failed.seq > mark);
}

/**
 * The text writes under way. For a caller that must not go on before the text is stored (a reload,
 * an agent turn that reads the notes): `save()` returns early when it has nothing new to write, and
 * a tab that switched or closed no longer has a view to ask.
 */
export function textWritesUnderWay(): TextWrite[] {
  return Array.from(textWrites);
}

// The text a view wrote last: the `modify` event of that write must not be taken for an outside change,
// even when the view was cleared in the meantime (`save(true)`).
const ownWrite = new WeakMap<TextFileView, string>();

// Another client, the agent or a plugin changed the file: show the new text. Not when it is the
// view's own save coming back, and not over text the user has not saved yet (that text wins and is
// written by the next save).
async function reloadIfChanged(view: TextFileView, file: O.TFile): Promise<void> {
  if (!savedText.has(view)) return;
  let data: string;
  try {
    data = await view.app.vault.read(file);
  } catch {
    return;
  }
  const baseline = savedText.get(view);
  if (view.file !== file || !savedText.has(view) || data === baseline || data === ownWrite.get(view)) return;
  if (baseline !== null && view.getViewData() !== baseline) return;
  view.data = data;
  savedText.set(view, data);
  storedText.set(view, data);
  view.setViewData(data, false);
}
