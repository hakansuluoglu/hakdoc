// Test support for the file tree: a small app around a real tree of `TFile` / `TFolder` objects,
// with the vault operations the pane uses. Not imported by application code.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { Events, Scope, TFile, TFolder } from '@obsidian';
import type * as O from 'obsidian';
import { FileActions } from './actions';
import { FileExplorerView } from './view';

function parentOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '/' : path.slice(0, slash);
}

export class RigVault extends Events {
  root: TFolder;
  byPath = new Map<string, O.TAbstractFile>();
  config: Record<string, unknown> = {};
  /** Every rename asked of the file manager, as `[from, to]`. */
  renames: Array<[string, string]> = [];
  trashed: string[] = [];
  /** Text of the notes that have any, for a real `FileManager` working on this vault. */
  texts = new Map<O.TAbstractFile, string>();
  private clock = 1000;

  constructor() {
    super();
    this.root = new TFolder(this as any, '/');
    this.byPath.set('/', this.root);
  }

  getRoot(): TFolder {
    return this.root;
  }
  getAbstractFileByPath(path: string): O.TAbstractFile | null {
    return this.byPath.get(path) ?? null;
  }
  getAbstractFileByPathInsensitive(path: string): O.TAbstractFile | null {
    const wanted = path.toLowerCase();
    for (const [key, file] of this.byPath) if (key.toLowerCase() === wanted) return file;
    return null;
  }
  getAllLoadedFiles(): O.TAbstractFile[] {
    return [...this.byPath.values()];
  }
  getConfig(key: string): unknown {
    return this.config[key];
  }
  setConfig(key: string, value: unknown): void {
    this.config[key] = value;
    this.trigger('config-changed', key);
  }
  getAvailablePath(base: string, extension: string): string {
    const suffix = extension ? `.${extension}` : '';
    let candidate = `${base}${suffix}`;
    for (let n = 1; this.getAbstractFileByPathInsensitive(candidate); n++) candidate = `${base} ${n}${suffix}`;
    return candidate;
  }
  getResourcePath(file: O.TFile): string {
    return `/files/${file.path}`;
  }

  private ensureFolder(path: string): TFolder {
    if (path === '/' || path === '') return this.root;
    const existing = this.byPath.get(path);
    if (existing instanceof TFolder) return existing;
    const parent = this.ensureFolder(parentOf(path));
    const folder = new TFolder(this as any, path);
    folder.parent = parent;
    parent.children.push(folder);
    this.byPath.set(path, folder);
    this.trigger('create', folder);
    return folder;
  }

  /** Adds a file (with its folders), or a folder when the path ends with `/`. */
  add(path: string, stat: Partial<O.FileStats> = {}): O.TAbstractFile {
    if (path.endsWith('/')) return this.ensureFolder(path.slice(0, -1));
    const parent = this.ensureFolder(parentOf(path));
    const file = new TFile(this as any, path);
    const time = this.clock++;
    file.stat = { ctime: time, mtime: time, size: 0, ...stat };
    file.parent = parent;
    parent.children.push(file);
    this.byPath.set(path, file);
    this.trigger('create', file);
    return file;
  }

  async create(path: string): Promise<O.TFile> {
    return this.add(path) as O.TFile;
  }
  async createBinary(path: string): Promise<O.TFile> {
    return this.add(path) as O.TFile;
  }
  async createFolder(path: string): Promise<O.TFolder> {
    return this.ensureFolder(path);
  }

  remove(file: O.TAbstractFile): void {
    const drop = (entry: O.TAbstractFile): void => {
      if (entry instanceof TFolder) for (const child of [...entry.children]) drop(child);
      this.byPath.delete(entry.path);
      (entry as any).deleted = true;
      this.trigger('delete', entry);
    };
    const parent = file.parent;
    drop(file);
    if (parent) parent.children = parent.children.filter((child) => child !== file);
  }

  move(file: O.TAbstractFile, newPath: string): void {
    const oldPath = file.path;
    const moved: Array<[O.TAbstractFile, string]> = [];
    const collect = (entry: O.TAbstractFile): void => {
      moved.push([entry, entry.path]);
      if (entry instanceof TFolder) for (const child of entry.children) collect(child);
    };
    collect(file);
    if (file.parent) file.parent.children = file.parent.children.filter((child) => child !== file);
    for (const [entry, from] of moved) {
      this.byPath.delete(from);
      (entry as any).setPath(newPath + from.slice(oldPath.length));
      this.byPath.set(entry.path, entry);
    }
    const parent = this.ensureFolder(parentOf(newPath));
    file.parent = parent;
    parent.children.push(file);
    for (const [entry, from] of moved) this.trigger('rename', entry, from);
  }

  // What a real `FileManager` needs for a rename with links.
  getFiles(): O.TFile[] {
    return [...this.byPath.values()].filter((file): file is O.TFile => file instanceof TFile);
  }
  getMarkdownFiles(): O.TFile[] {
    return this.getFiles().filter((file) => file.extension === 'md');
  }
  async rename(file: O.TAbstractFile, newPath: string): Promise<void> {
    this.move(file, newPath);
  }
  async cachedRead(file: O.TFile): Promise<string> {
    return this.texts.get(file) ?? '';
  }
  async process(file: O.TFile, fn: (text: string) => string): Promise<string> {
    const text = fn(this.texts.get(file) ?? '');
    this.texts.set(file, text);
    return text;
  }
}

export interface Rig {
  app: any;
  vault: RigVault;
  view: FileExplorerView;
  actions: FileActions;
  /** Files opened through the workspace, as `[path, pane]`. */
  opened: Array<[string, unknown]>;
  /** Makes `path` the file of the active tab. */
  setActive(path: string | null): void;
  /** `data-path` of the rows in the DOM, top to bottom. */
  rows(): string[];
  row(path: string): HTMLElement;
  frame(): Promise<void>;
}

/** Builds the app, mounts the pane in the page and opens it. */
export async function createRig(paths: string[], options: { config?: Record<string, unknown>; storage?: Record<string, unknown> } = {}): Promise<Rig> {
  const vault = new RigVault();
  Object.assign(vault.config, options.config ?? {});
  for (const path of paths) vault.add(path);
  const storage: Record<string, unknown> = { ...(options.storage ?? {}) };
  const opened: Array<[string, unknown]> = [];
  let active: O.TFile | null = null;
  const registered = new Set(['md', 'png', 'pdf']);
  const workspace = Object.assign(new Events(), {
    getActiveFile: () => active,
    getLeaf: (pane: unknown) => ({
      openFile: async (file: O.TFile) => {
        opened.push([file.path, pane]);
      },
    }),
    requestSaveLayout: () => {},
    getLeavesOfType: () => [],
  });
  const app: any = {
    vault,
    workspace,
    scope: new Scope(),
    viewRegistry: Object.assign(new Events(), {
      isExtensionRegistered: (extension: string) => registered.has(extension),
      getTypeByExtension: (extension: string) => (registered.has(extension) ? 'view' : undefined),
    }),
    fileManager: {
      getNewFileParent: () => vault.root,
      createNewMarkdownFile: async (folder: O.TFolder) => vault.add(vault.getAvailablePath(folder.path === '/' ? 'Untitled' : `${folder.path}/Untitled`, 'md')),
      renameFile: async (file: O.TAbstractFile, newPath: string) => {
        vault.renames.push([file.path, newPath]);
        vault.move(file, newPath);
      },
      renameFileInBatch: async (file: O.TAbstractFile, newPath: string) => {
        vault.renames.push([file.path, newPath]);
        vault.move(file, newPath);
      },
      trashFile: async (file: O.TAbstractFile) => {
        vault.trashed.push(file.path);
        vault.remove(file);
        return true;
      },
      promptForDeletion: async (file: O.TAbstractFile) => {
        vault.trashed.push(file.path);
        vault.remove(file);
        return true;
      },
    },
    dragManager: { draggable: null },
    loadLocalStorage: (key: string) => storage[key] ?? null,
    saveLocalStorage: (key: string, value: unknown) => {
      if (value) storage[key] = value;
      else delete storage[key];
    },
    storage,
  };
  const actions = new FileActions(app);
  const view = new FileExplorerView({ app } as any, { actions });
  await (view as any).open(document.body);
  const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  return {
    app,
    vault,
    view,
    actions,
    opened,
    setActive(path) {
      const file = path === null ? null : vault.getAbstractFileByPath(path);
      active = file instanceof TFile ? file : null;
      workspace.trigger('file-open', active);
    },
    rows: () => Array.from(view.filesEl.querySelectorAll('.tree-item-self'), (el) => el.getAttribute('data-path') ?? ''),
    row(path) {
      const el = Array.from(view.filesEl.querySelectorAll<HTMLElement>('.tree-item-self')).find((candidate) => candidate.getAttribute('data-path') === path);
      if (!el) throw new Error(`no row for ${path}`);
      return el;
    },
    frame,
  };
}
