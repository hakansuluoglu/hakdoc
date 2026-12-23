// Test support: a small in-memory vault and app with just the members the metadata cache and the
// property type manager consume. Not part of the app bundle.
import type * as O from 'obsidian';
import { Events } from '../base/events';
import type * as I from '../internal';

export interface FakeFile {
  path: string;
  name: string;
  basename: string;
  extension: string;
  stat: { ctime: number; mtime: number; size: number };
  parent: FakeFolder | null;
  vault: FakeVault;
}

export interface FakeFolder {
  path: string;
  name: string;
  children: Array<FakeFile | FakeFolder>;
  parent: FakeFolder | null;
  vault: FakeVault;
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function parentOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '/' : path.slice(0, slash);
}

function setNames(file: FakeFile, path: string): void {
  file.path = path;
  file.name = nameOf(path);
  const dot = file.name.lastIndexOf('.');
  const hasExtension = dot > 0 && dot < file.name.length - 1;
  file.extension = hasExtension ? file.name.slice(dot + 1).toLowerCase() : '';
  file.basename = hasExtension ? file.name.slice(0, dot) : file.name;
}

const encoder = new TextEncoder();

export class FakeVault extends Events {
  configDir = '.obsidian';
  config: Record<string, unknown> = {};
  /** Text of every file, by path. */
  contents = new Map<string, string>();
  /** Files outside the tree (config files), by path. */
  hidden = new Map<string, string>();
  fileMap: Record<string, FakeFile | FakeFolder> = {};
  /** Paths handed to `cachedRead` / `adapter.read`, in order. */
  reads: string[] = [];
  /** When set, reads of these paths reject. */
  failing = new Set<string>();
  /** Artificial latency of a read, in milliseconds. */
  readDelay = 0;
  private clock = 1_000;
  private root: FakeFolder;

  adapter = {
    read: (path: string): Promise<string> => this.readPath(path),
    write: async (path: string, data: string): Promise<void> => {
      this.hidden.set(path, data);
    },
    exists: async (path: string): Promise<boolean> => this.hidden.has(path) || this.contents.has(path),
  };

  constructor() {
    super();
    this.root = { path: '/', name: '', children: [], parent: null, vault: this };
    this.fileMap['/'] = this.root;
  }

  // --- what the code under test calls ---

  getFiles(): O.TFile[] {
    return Object.values(this.fileMap).filter((item): item is FakeFile => !('children' in item)) as unknown as O.TFile[];
  }

  getMarkdownFiles(): O.TFile[] {
    return this.getFiles().filter((file) => file.extension === 'md');
  }

  getAbstractFileByPath(path: string): O.TAbstractFile | null {
    return (Object.prototype.hasOwnProperty.call(this.fileMap, path) ? this.fileMap[path] : null) as O.TAbstractFile | null;
  }

  cachedRead(file: O.TFile): Promise<string> {
    return this.readPath(file.path);
  }

  getConfig(key: string): unknown {
    return this.config[key];
  }

  setConfig(key: string, value: unknown): void {
    this.config[key] = value;
    this.trigger('config-changed', key);
  }

  getConfigFile(name: string): string {
    return `${this.configDir}/${name}.json`;
  }

  async readConfigJson(name: string): Promise<unknown | null> {
    const text = this.hidden.get(this.getConfigFile(name));
    if (text === undefined) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  async writeConfigJson(name: string, data: unknown): Promise<void> {
    this.hidden.set(this.getConfigFile(name), JSON.stringify(data, null, 2));
    this.trigger('raw', this.getConfigFile(name));
  }

  // --- how a test drives it ---

  private async readPath(path: string): Promise<string> {
    this.reads.push(path);
    if (this.readDelay > 0) await new Promise((resolve) => setTimeout(resolve, this.readDelay));
    if (this.failing.has(path)) throw new Error(`read failed: ${path}`);
    const text = this.contents.get(path);
    if (text === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
    return text;
  }

  private folder(path: string): FakeFolder {
    if (path === '/' || path === '') return this.root;
    const existing = this.fileMap[path];
    if (existing && 'children' in existing) return existing;
    const parent = this.folder(parentOf(path));
    const folder: FakeFolder = { path, name: nameOf(path), children: [], parent, vault: this };
    parent.children.push(folder);
    this.fileMap[path] = folder;
    this.trigger('create', folder);
    return folder;
  }

  private stat(text: string, mtime?: number): { ctime: number; mtime: number; size: number } {
    this.clock += 10;
    return { ctime: this.clock, mtime: mtime ?? this.clock, size: encoder.encode(text).length };
  }

  /** Adds a file and fires `create`, parents first. */
  add(path: string, text: string = '', mtime?: number): O.TFile {
    const parent = this.folder(parentOf(path));
    const file: FakeFile = { path: '', name: '', basename: '', extension: '', stat: this.stat(text, mtime), parent, vault: this };
    setNames(file, path);
    parent.children.push(file);
    this.fileMap[path] = file;
    this.contents.set(path, text);
    this.trigger('create', file);
    return file as unknown as O.TFile;
  }

  /** Replaces a file's text and fires `modify`. */
  change(path: string, text: string): O.TFile {
    const file = this.fileMap[path] as FakeFile;
    file.stat = { ...this.stat(text), ctime: file.stat.ctime };
    this.contents.set(path, text);
    this.trigger('modify', file);
    return file as unknown as O.TFile;
  }

  /** Removes a file or a folder with everything in it; `delete` fires per file, then for the folder. */
  remove(path: string): void {
    const item = this.fileMap[path];
    if (!item) return;
    if ('children' in item) {
      for (const child of [...item.children]) this.remove(child.path);
    } else {
      this.contents.delete(path);
    }
    delete this.fileMap[path];
    const siblings = item.parent?.children;
    if (siblings) siblings.splice(siblings.indexOf(item), 1);
    this.trigger('delete', item);
  }

  /** Moves a file, or a folder with its content: the same objects get new paths, `rename` fires for each. */
  move(oldPath: string, newPath: string, options: { folderEventOnly?: boolean; folderEventFirst?: boolean } = {}): void {
    const item = this.fileMap[oldPath];
    if (!item) return;
    const events: Array<[FakeFile | FakeFolder, string]> = [];
    const relocate = (node: FakeFile | FakeFolder, from: string, to: string): void => {
      delete this.fileMap[from];
      this.fileMap[to] = node;
      if ('children' in node) {
        node.path = to;
        node.name = nameOf(to);
        events.push([node, from]);
        for (const child of node.children) relocate(child, child.path, to + child.path.slice(from.length));
      } else {
        const text = this.contents.get(from)!;
        this.contents.delete(from);
        this.contents.set(to, text);
        setNames(node, to);
        events.push([node, from]);
      }
    };
    const siblings = item.parent?.children;
    if (siblings) siblings.splice(siblings.indexOf(item), 1);
    const parent = this.folder(parentOf(newPath));
    item.parent = parent;
    parent.children.push(item);
    relocate(item, oldPath, newPath);
    const isFolder = 'children' in item;
    const ordered = isFolder && !options.folderEventFirst ? [...events.slice(1), events[0]!] : events;
    for (const [node, from] of options.folderEventOnly ? [events[0]!] : ordered) this.trigger('rename', node, from);
  }
}

export interface FakeApp {
  appId: string;
  vault: FakeVault;
  api?: { readMany(paths: string[]): Promise<Record<string, { data: string; mtime: number; size: number } | null>> };
  metadataCache?: unknown;
  metadataTypeManager?: unknown;
  workspace?: unknown;
  internalPlugins?: unknown;
}

let appCounter = 0;

/** A fake app around a fresh vault. `readMany` adds the server's batch route, counting its calls in `batches`. */
export function createFakeApp(options: { readMany?: boolean; appId?: string } = {}): { app: I.AppInternal; fake: FakeApp; vault: FakeVault; batches: string[][] } {
  const vault = new FakeVault();
  const batches: string[][] = [];
  const fake: FakeApp = { appId: options.appId ?? `test${(appCounter += 1).toString(16).padStart(12, '0')}`, vault };
  if (options.readMany) {
    fake.api = {
      async readMany(paths) {
        batches.push(paths);
        if (vault.readDelay > 0) await new Promise((resolve) => setTimeout(resolve, vault.readDelay));
        const out: Record<string, { data: string; mtime: number; size: number } | null> = {};
        for (const path of paths) {
          const file = vault.fileMap[path] as FakeFile | undefined;
          const text = vault.contents.get(path);
          out[path] = file && text !== undefined ? { data: text, mtime: file.stat.mtime, size: file.stat.size } : null;
        }
        return out;
      },
    };
  }
  return { app: fake as unknown as I.AppInternal, fake, vault, batches };
}

/** Resolves once the cache has nothing left to parse or resolve. */
export function settled(cache: { onCleanCache(callback: () => void): void }): Promise<void> {
  return new Promise((resolve) => cache.onCleanCache(resolve));
}
