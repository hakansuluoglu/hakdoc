// A small stand-in `app` for workspace/ tests: the real base layer (events, scopes) and the real
// workspace/ classes, with minimal fakes for what the other owners provide (vault, metadata cache,
// commands, file manager). Used by the unit tests and bundled into the Playwright spec's page.
import type * as O from 'obsidian';
import { Events } from '../base/events';
import { Keymap, Scope } from '../base/keymap';
import type { AppInternal } from '../internal';
import { TFile, TFolder } from '../vault/files';
import { DragManager } from './drag-manager';
import { MobileNavbar, MobileQuickActions, MobileTabSwitcher } from './mobile';
import { StatusBar } from './status-bar';
import { ViewRegistry } from './view-registry';
import { TextFileView } from './views';
import { Workspace } from './workspace';

export interface FakeAppOptions {
  /** Vault files: path → text. */
  files?: Record<string, string>;
  /** Files only the adapter sees (config folder): path → text. */
  adapterFiles?: Record<string, string>;
  config?: Record<string, unknown>;
}

export interface FakeApp {
  app: AppInternal;
  workspace: Workspace;
  /** Everything the adapter holds, vault files included. */
  disk: Map<string, string>;
  /** Paths written through the adapter, in order. */
  writes: string[];
  file(path: string): O.TFile;
  addFile(path: string, text?: string): O.TFile;
  executed: string[];
}

class FakeVault extends Events {
  configDir = '.obsidian';
  config: Record<string, unknown>;
  fileMap: Record<string, O.TAbstractFile> = {};
  root: TFolder;
  adapter: { read(path: string): Promise<string>; write(path: string, data: string): Promise<void>; exists(path: string): Promise<boolean> };

  constructor(
    public disk: Map<string, string>,
    public writes: string[],
    config: Record<string, unknown>,
  ) {
    super();
    this.config = config;
    this.root = makeFolder(this, '/', null);
    this.fileMap['/'] = this.root;
    this.adapter = {
      read: async (path) => {
        const text = disk.get(path);
        if (text === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
        return text;
      },
      write: async (path, data) => {
        disk.set(path, data);
        writes.push(path);
      },
      exists: async (path) => disk.has(path),
    };
  }

  getName(): string {
    return 'Test vault';
  }

  getConfig(key: string): unknown {
    return this.config[key];
  }

  getConfigFile(name: string): string {
    return `${this.configDir}/${name}.json`;
  }

  getAbstractFileByPath(path: string): O.TAbstractFile | null {
    return this.fileMap[path] ?? null;
  }

  getFiles(): O.TFile[] {
    return Object.values(this.fileMap).filter((file): file is O.TFile => file instanceof TFile);
  }

  getAllLoadedFiles(): O.TAbstractFile[] {
    return Object.values(this.fileMap);
  }

  getResourcePath(file: O.TFile): string {
    return `/api/fs/file?path=${encodeURIComponent(file.path)}`;
  }

  async read(file: O.TFile): Promise<string> {
    return this.adapter.read(file.path);
  }

  async cachedRead(file: O.TFile): Promise<string> {
    return this.adapter.read(file.path);
  }

  async readBinary(file: O.TFile): Promise<ArrayBuffer> {
    return new TextEncoder().encode(await this.adapter.read(file.path)).buffer as ArrayBuffer;
  }

  async modify(file: O.TFile, data: string): Promise<void> {
    this.disk.set(file.path, data);
    this.writes.push(file.path);
    this.trigger('modify', file);
  }

  async process(file: O.TFile, fn: (data: string) => string): Promise<string> {
    const next = fn(this.disk.get(file.path) ?? '');
    await this.modify(file, next);
    return next;
  }

  async create(path: string, data: string): Promise<O.TFile> {
    if (this.fileMap[path]) throw new Error('File already exists.');
    this.disk.set(path, data);
    const file = this.add(path);
    this.trigger('create', file);
    return file;
  }

  async createFolder(path: string): Promise<O.TFolder> {
    return this.folder(path);
  }

  getAvailablePath(base: string, extension: string): string {
    let path = `${base}.${extension}`;
    for (let n = 1; this.fileMap[path]; n++) path = `${base} ${n}.${extension}`;
    return path;
  }

  folder(path: string): TFolder {
    if (path === '' || path === '/') return this.root;
    const existing = this.fileMap[path];
    if (existing instanceof TFolder) return existing;
    const slash = path.lastIndexOf('/');
    const parent = this.folder(slash === -1 ? '/' : path.slice(0, slash));
    const folder = makeFolder(this, path, parent);
    this.fileMap[path] = folder;
    return folder;
  }

  add(path: string): O.TFile {
    const slash = path.lastIndexOf('/');
    const parent = this.folder(slash === -1 ? '/' : path.slice(0, slash));
    // Not `new TFile()`: vault/'s real constructor may take arguments this stand-in does not know.
    const file = Object.create(TFile.prototype) as TFile;
    const name = path.slice(slash + 1);
    const dot = name.lastIndexOf('.');
    Object.assign(file, {
      vault: this,
      path,
      name,
      basename: dot === -1 ? name : name.slice(0, dot),
      extension: dot === -1 ? '' : name.slice(dot + 1),
      parent,
      stat: { ctime: 0, mtime: 0, size: 0 },
    });
    parent.children.push(file);
    this.fileMap[path] = file;
    return file;
  }

  rename(file: O.TFile, newPath: string): void {
    const oldPath = file.path;
    const text = this.disk.get(oldPath);
    this.disk.delete(oldPath);
    if (text !== undefined) this.disk.set(newPath, text);
    delete this.fileMap[oldPath];
    const name = newPath.slice(newPath.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    Object.assign(file, { path: newPath, name, basename: dot === -1 ? name : name.slice(0, dot), extension: dot === -1 ? '' : name.slice(dot + 1) });
    this.fileMap[newPath] = file;
    this.trigger('rename', file, oldPath);
  }

  remove(file: O.TFile): void {
    this.disk.delete(file.path);
    delete this.fileMap[file.path];
    this.trigger('delete', file);
  }
}

function makeFolder(vault: FakeVault, path: string, parent: TFolder | null): TFolder {
  const folder = Object.create(TFolder.prototype) as TFolder;
  Object.assign(folder, { vault, path, name: path === '/' ? '' : path.slice(path.lastIndexOf('/') + 1), parent, children: [] });
  if (parent) parent.children.push(folder);
  return folder;
}

class FakeCommands extends Events {
  commands: Record<string, O.Command> = {};
  editorCommands: Record<string, O.Command> = {};
  executed: string[] = [];

  addCommand(command: O.Command): void {
    this.commands[command.id] = command;
    this.trigger('changed');
  }

  removeCommand(id: string): void {
    delete this.commands[id];
    this.trigger('changed');
  }

  findCommand(id: string): O.Command | undefined {
    return this.commands[id];
  }

  listCommands(): O.Command[] {
    return Object.values(this.commands);
  }

  executeCommandById(id: string): boolean {
    const command = this.commands[id];
    return command ? this.executeCommand(command) : false;
  }

  executeCommand(command: O.Command): boolean {
    this.executed.push(command.id);
    if (command.checkCallback) command.checkCallback(false);
    else command.callback?.();
    return true;
  }
}

/** Builds the fake `app` up to the point where `new App()` has run its first construction group. */
export function createFakeApp(options: FakeAppOptions = {}): FakeApp {
  const disk = new Map<string, string>(Object.entries({ ...(options.files ?? {}), ...(options.adapterFiles ?? {}) }));
  const writes: string[] = [];
  const vault = new FakeVault(disk, writes, options.config ?? {});
  for (const path of Object.keys(options.files ?? {})) vault.add(path);

  const scope = new Scope();
  const commands = new FakeCommands();
  const appContainerEl = createDiv('app-container');
  const horizontalMainContainerEl = appContainerEl.createDiv('horizontal-main-container');
  const workspaceEl = horizontalMainContainerEl.createDiv('workspace');
  const statusBarEl = appContainerEl.createDiv('status-bar');

  const partial: Record<string, unknown> = {
    viewRegistry: new ViewRegistry(),
    scope,
    keymap: new Keymap(scope),
    commands,
    vault,
    dom: { appContainerEl, horizontalMainContainerEl, workspaceEl, statusBarEl },
    plugins: { loadingPluginId: null, plugins: {} },
    setting: { open: () => undefined },
    hotkeyManager: { printHotkeyForCommand: () => '' },
    metadataCache: {
      getFirstLinkpathDest(linkpath: string): O.TFile | null {
        const files = vault.getFiles();
        return (
          files.find((file) => file.path === linkpath) ??
          files.find((file) => file.path === `${linkpath}.md`) ??
          files.find((file) => file.basename === linkpath || file.name === linkpath) ??
          null
        );
      },
    },
    fileManager: {
      getNewFileParent: () => vault.root,
      async createNewNote(opts?: O.NewNoteOptions): Promise<O.TFile> {
        const name = opts?.name ?? 'Untitled';
        return vault.create(/\.[^./]+$/.test(name) ? name : `${name}.md`, '');
      },
      async renameFile(file: O.TFile, newPath: string): Promise<void> {
        vault.rename(file, newPath);
      },
    },
    getObsidianUrl: (file: O.TFile) => `obsidian://open?vault=Test%20vault&file=${encodeURIComponent(file.path.replace(/\.md$/, ''))}`,
  };
  const app = partial as unknown as AppInternal;
  partial.dragManager = new DragManager(app);

  // Second construction group (seams §2.1, step 3.3): the workspace, then what depends on it.
  const workspace = new Workspace(app, { containerEl: workspaceEl, editorSuggest: { suggests: [], currentSuggest: null } as never });
  partial.workspace = workspace;
  partial.statusBar = new StatusBar(app, statusBarEl);
  partial.mobileNavbar = new MobileNavbar(app);
  partial.mobileTabSwitcher = new MobileTabSwitcher(app);
  partial.mobileQuickActions = new MobileQuickActions(app);

  return {
    app,
    workspace,
    disk,
    writes,
    executed: commands.executed,
    file: (path) => {
      const file = vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) throw new Error(`no such file in the fake vault: ${path}`);
      return file;
    },
    addFile: (path, text = '') => {
      disk.set(path, text);
      return vault.add(path);
    },
  };
}

/** A minimal text file view (what editor/'s `MarkdownView` will be), registered for `md` by {@link registerNoteView}. */
export class NoteView extends TextFileView {
  static opened = 0;
  text = '';
  eState: Record<string, unknown> = {};
  inputEl: HTMLTextAreaElement;

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.inputEl = this.contentEl.createEl('textarea');
    this.inputEl.addEventListener('input', () => {
      this.text = this.inputEl.value;
      this.requestSave();
    });
  }

  getViewType(): string {
    return 'note';
  }

  canAcceptExtension(extension: string): boolean {
    return extension === 'md';
  }

  protected async onOpen(): Promise<void> {
    NoteView.opened += 1;
  }

  getViewData(): string {
    return this.text;
  }

  setViewData(data: string, _clear: boolean): void {
    this.text = data;
    this.inputEl.value = data;
  }

  clear(): void {
    this.text = '';
    this.inputEl.value = '';
  }

  getEphemeralState(): Record<string, unknown> {
    return this.eState;
  }

  setEphemeralState(state: unknown): void {
    // `focus` is an instruction, not a position (ED §3.5); the rest is what the view remembers.
    const { focus, ...rest } = (state ?? {}) as Record<string, unknown>;
    if (focus) this.inputEl.focus();
    if (Object.keys(rest).length > 0 || !focus) this.eState = rest;
  }
}

export function registerNoteView(app: AppInternal): void {
  app.viewRegistry.registerViewWithExtensions(['md'], 'note', (leaf) => new NoteView(leaf) as unknown as O.View);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Loads a layout and marks it ready, then lets the first notifications and callbacks run. */
export async function bootLayout(fake: FakeApp): Promise<void> {
  await fake.workspace.loadLayout();
  fake.workspace.markLayoutReady();
  await fake.workspace.layoutReadyCallbacksDone;
  await sleep(30);
}
