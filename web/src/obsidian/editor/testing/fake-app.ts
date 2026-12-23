// Test helper: the smallest `app` the edit components need, built from the real `Events` class.
// Other owners' objects (workspace, vault, commands) are fakes of the interfaces editor/ consumes.
import type { Extension } from '@codemirror/state';
import type * as O from 'obsidian';
import { Events } from '../../base/events';
import { Scope } from '../../base/keymap';
import type { EditorSuggestManager, MarkdownEditorOwner } from '../internal';

export interface FakeWorkspace extends Events {
  editorExtensions: Extension[];
  editorSuggest: EditorSuggestManager;
  activeEditor: unknown;
  _activeEditor: unknown;
  layoutReady: boolean;
  triggered: Array<{ name: string; args: unknown[] }>;
  unsetActiveEditor(info?: unknown): void;
  updateOptions(): void;
  getActiveViewOfType(type: unknown): unknown;
  openLinkText(linktext: string, sourcePath: string, newLeaf?: unknown): Promise<void>;
  opened: Array<{ linktext: string; sourcePath: string; newLeaf: unknown }>;
  getLeavesOfType(type: string): unknown[];
  iterateAllLeaves(cb: (leaf: unknown) => void): void;
}

export interface FakeApp {
  vault: Events & {
    config: Record<string, unknown>;
    getConfig(key: string): unknown;
    setConfig(key: string, value: unknown): void;
    files: Map<string, string>;
    getAbstractFileByPath(path: string): unknown;
    getResourcePath(file: { path: string }): string;
    getMarkdownFiles(): unknown[];
    getFiles(): unknown[];
    read(file: { path: string }): Promise<string>;
    cachedRead(file: { path: string }): Promise<string>;
    modify(file: { path: string }, data: string): Promise<void>;
  };
  workspace: FakeWorkspace;
  scope: Scope;
  keymap: { pushScope(scope: unknown): void; popScope(scope: unknown): void };
  commands: {
    commands: Record<string, O.Command>;
    editorCommands: Record<string, O.Command>;
    addCommand(command: O.Command): void;
    removeCommand(id: string): void;
    findCommand(id: string): O.Command | undefined;
    executeCommandById(id: string): boolean;
    executeCommand(command: O.Command): boolean;
    executed: string[];
  };
  metadataCache: Events & {
    getFileCache(file: unknown): O.CachedMetadata | null;
    getFirstLinkpathDest(linkpath: string, sourcePath: string): unknown;
    getTags?(): Record<string, number>;
    caches: Map<string, O.CachedMetadata>;
  };
  fileManager: { generateMarkdownLink(file: { path: string; basename?: string }, sourcePath: string, subpath?: string, alias?: string): string };
  foldManager: { load(file: unknown): unknown; save(file: unknown, info: unknown): void; saved: Map<string, unknown> };
  mobileToolbar: { update(): void; updates: number };
  loadLocalStorage(key: string): unknown;
  saveLocalStorage(key: string, value: unknown): void;
  appId: string;
}

export function fakeFile(path: string): O.TFile {
  const name = path.split('/').pop()!;
  const dot = name.lastIndexOf('.');
  return {
    path,
    name,
    basename: dot > 0 ? name.slice(0, dot) : name,
    extension: dot > 0 ? name.slice(dot + 1) : '',
    stat: { ctime: 0, mtime: 0, size: 0 },
    parent: null,
    vault: null,
  } as unknown as O.TFile;
}

export function createFakeApp(config: Record<string, unknown> = {}): FakeApp & O.App {
  const storage = new Map<string, unknown>();
  const vault = Object.assign(new Events(), {
    config,
    files: new Map<string, string>(),
    getConfig(this: { config: Record<string, unknown> }, key: string) {
      return this.config[key];
    },
    setConfig(this: Events & { config: Record<string, unknown> }, key: string, value: unknown) {
      this.config[key] = value;
      this.trigger('config-changed', key);
    },
    getAbstractFileByPath(this: { files: Map<string, string> }, path: string) {
      return this.files.has(path) ? fakeFile(path) : null;
    },
    getResourcePath(file: { path: string }) {
      return `/vault-resource/${encodeURI(file.path)}`;
    },
    getMarkdownFiles(this: { files: Map<string, string> }) {
      return [...this.files.keys()].filter((p) => p.endsWith('.md')).map(fakeFile);
    },
    getFiles(this: { files: Map<string, string> }) {
      return [...this.files.keys()].map(fakeFile);
    },
    async read(this: { files: Map<string, string> }, file: { path: string }) {
      return this.files.get(file.path) ?? '';
    },
    async cachedRead(this: { files: Map<string, string> }, file: { path: string }) {
      return this.files.get(file.path) ?? '';
    },
    async modify(this: Events & { files: Map<string, string> }, file: { path: string }, data: string) {
      this.files.set(file.path, data);
      this.trigger('modify', file);
    },
  });

  const editorSuggest: EditorSuggestManager & { calls: Array<{ typed: boolean }> } = {
    suggests: [],
    currentSuggest: null,
    calls: [],
    addSuggest(suggest) {
      this.suggests.push(suggest);
    },
    removeSuggest(suggest) {
      this.suggests.remove(suggest);
    },
    trigger(_editor, _file, typed) {
      this.calls.push({ typed });
    },
  };

  const workspace = new Events() as FakeWorkspace;
  const trigger = workspace.trigger.bind(workspace);
  Object.assign(workspace, {
    editorExtensions: [],
    editorSuggest,
    _activeEditor: null,
    layoutReady: true,
    triggered: [],
    opened: [],
    trigger(name: string, ...args: unknown[]) {
      workspace.triggered.push({ name, args });
      trigger(name, ...args);
    },
    unsetActiveEditor(info?: unknown) {
      if (info === undefined || workspace._activeEditor === info) workspace._activeEditor = null;
    },
    updateOptions() {},
    getActiveViewOfType() {
      return null;
    },
    async openLinkText(linktext: string, sourcePath: string, newLeaf?: unknown) {
      workspace.opened.push({ linktext, sourcePath, newLeaf });
    },
    getLeavesOfType() {
      return [];
    },
    iterateAllLeaves() {},
  });
  Object.defineProperty(workspace, 'activeEditor', {
    get: () => workspace._activeEditor,
    set: (value) => {
      workspace._activeEditor = value;
    },
    configurable: true,
  });

  const scope = new Scope();
  const commands: FakeApp['commands'] = {
    commands: {},
    editorCommands: {},
    executed: [],
    addCommand(command) {
      this.commands[command.id] = command;
      if (command.editorCallback || command.editorCheckCallback) this.editorCommands[command.id] = command;
    },
    removeCommand(id) {
      delete this.commands[id];
      delete this.editorCommands[id];
    },
    findCommand(id) {
      return this.commands[id];
    },
    executeCommandById(id) {
      const command = this.commands[id];
      return command ? this.executeCommand(command) : false;
    },
    executeCommand(command) {
      this.executed.push(command.id);
      const active = workspace.activeEditor as { editor?: O.Editor } | null;
      if (command.editorCheckCallback && active?.editor) command.editorCheckCallback(false, active.editor, active as O.MarkdownView);
      else if (command.editorCallback && active?.editor) command.editorCallback(active.editor, active as O.MarkdownView);
      else if (command.checkCallback) command.checkCallback(false);
      else command.callback?.();
      return true;
    },
  };

  const metadataCache = Object.assign(new Events(), {
    caches: new Map<string, O.CachedMetadata>(),
    getFileCache(this: { caches: Map<string, O.CachedMetadata> }, file: { path: string } | null) {
      return file ? (this.caches.get(file.path) ?? null) : null;
    },
    getFirstLinkpathDest(linkpath: string) {
      const path = linkpath.split('#')[0]!;
      for (const key of vault.files.keys()) {
        if (key == path || key == `${path}.md` || key.endsWith(`/${path}.md`) || key.endsWith(`/${path}`)) return fakeFile(key);
      }
      return null;
    },
  });

  const app: FakeApp = {
    vault,
    workspace,
    scope,
    keymap: { pushScope() {}, popScope() {} },
    commands,
    metadataCache,
    fileManager: {
      generateMarkdownLink(file, _sourcePath, subpath, alias) {
        const base = file.path.endsWith('.md') ? file.path.slice(0, -3).split('/').pop()! : file.path;
        return `[[${base}${subpath ?? ''}${alias ? `|${alias}` : ''}]]`;
      },
    },
    foldManager: {
      saved: new Map(),
      load(file: { path: string }) {
        return this.saved.get(file.path) ?? null;
      },
      save(file: { path: string }, info) {
        this.saved.set(file.path, info);
      },
    } as FakeApp['foldManager'],
    mobileToolbar: {
      updates: 0,
      update() {
        this.updates++;
      },
    },
    loadLocalStorage: (key) => storage.get(key) ?? null,
    saveLocalStorage: (key, value) => {
      if (value == null) storage.delete(key);
      else storage.set(key, value);
    },
    appId: 'test-app',
  };
  return app as unknown as FakeApp & O.App;
}

/** A plain-object owner in the style of Kanban's: no leaf, no save. */
export function createFakeOwner(app: O.App, file: O.TFile | null = null): MarkdownEditorOwner & { scrolled: number } {
  const owner = {
    app,
    file,
    editMode: null as MarkdownEditorOwner['editMode'],
    scroll: 0,
    scrolled: 0,
    getMode: () => 'source' as const,
    showSearch() {},
    toggleMode() {},
    onMarkdownScroll() {
      owner.scrolled++;
    },
    get editor(): O.Editor | undefined {
      return owner.editMode?.editor;
    },
    get path(): string {
      return file?.path ?? '';
    },
  };
  return owner;
}
