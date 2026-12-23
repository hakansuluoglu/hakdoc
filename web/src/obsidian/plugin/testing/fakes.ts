// Small stand-ins for the objects the other owners build (vault, workspace, registries, metadata,
// editor pieces), written against the seam interfaces. With them `App` boots completely: in unit
// tests on an in-memory adapter, in the end-to-end spec on the real server. Never imported by app code.
/* eslint-disable @typescript-eslint/no-explicit-any */
import type * as O from 'obsidian';
import type { ServerApi, TreeEntry } from '../../../server/api';
import type { ServerEvents } from '../../../server/events';
import { Events } from '../../base/events';
import { Keymap, Scope } from '../../base/keymap';
import type * as I from '../../internal';
import { AppCli } from '../cli';
import { CommandManager } from '../commands';
import { CustomCss } from '../custom-css';
import { HotkeyManager } from '../hotkeys';
import { InternalPluginManager } from '../internal-plugins';
import { PluginManager } from '../plugin-manager';
import { SecretStorage } from '../secret-storage';

type AnyApp = any;

function enoent(path: string): Error & { code: string } {
  return Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' });
}

function parentOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

interface MemoryFile {
  data: string;
  mtime: number;
  ctime: number;
}

/** An in-memory `DataAdapter` with the behaviour the seams promise: `ENOENT` codes, stored mtimes, dot entries listed. */
export class MemoryAdapter {
  basePath = 'memory-vault';
  fs = { uri: 'memory://' };
  files = new Map<string, MemoryFile>();
  folders = new Set<string>(['']);
  /** Called for every change, own writes included, like the server's change feed. */
  onChange: ((path: string) => void) | null = null;
  /** Paths read since the last reset; lets tests assert what was (not) fetched. */
  reads: string[] = [];

  constructor(_api?: unknown, initial: Record<string, string> = {}) {
    for (const [path, data] of Object.entries(initial)) this.seed(path, data);
  }

  /** Puts a file in place without a change notification. */
  seed(path: string, data: string, mtime: number = 1_000): void {
    this.ensureFolder(parentOf(path));
    this.files.set(path, { data, mtime, ctime: mtime });
  }

  /** Writes as another client would: the change is announced and carries its own modification time. */
  externalWrite(path: string, data: string, mtime: number = Date.now()): void {
    this.seed(path, data, mtime);
    this.onChange?.(path);
  }

  private ensureFolder(path: string): void {
    while (path !== '' && !this.folders.has(path)) {
      this.folders.add(path);
      path = parentOf(path);
    }
  }

  prime(): void {}
  getName(): string {
    return 'memory-vault';
  }
  getResourcePath(path: string): string {
    return `memory://${path}`;
  }
  async exists(path: string): Promise<boolean> {
    return this.files.has(path) || this.folders.has(path);
  }
  async stat(path: string): Promise<O.Stat | null> {
    const file = this.files.get(path);
    if (file) return { type: 'file', ctime: file.ctime, mtime: file.mtime, size: file.data.length };
    return this.folders.has(path) ? { type: 'folder', ctime: 0, mtime: 0, size: 0 } : null;
  }
  async list(path: string): Promise<O.ListedFiles> {
    if (!this.folders.has(path)) throw enoent(path);
    const direct = (candidate: string): boolean => candidate !== '' && parentOf(candidate) === path;
    return { files: [...this.files.keys()].filter(direct).sort(), folders: [...this.folders].filter(direct).sort() };
  }
  async read(path: string): Promise<string> {
    this.reads.push(path);
    const file = this.files.get(path);
    if (!file) throw enoent(path);
    return file.data;
  }
  async readBinary(path: string): Promise<ArrayBuffer> {
    return new TextEncoder().encode(await this.read(path)).buffer as ArrayBuffer;
  }
  async write(path: string, data: string, options?: O.DataWriteOptions): Promise<void> {
    const existing = this.files.get(path);
    const mtime = options?.mtime ?? Date.now();
    this.ensureFolder(parentOf(path));
    this.files.set(path, { data, mtime, ctime: options?.ctime ?? existing?.ctime ?? mtime });
    this.onChange?.(path);
  }
  async writeBinary(path: string, data: ArrayBuffer, options?: O.DataWriteOptions): Promise<void> {
    await this.write(path, new TextDecoder().decode(data), options);
  }
  async append(path: string, data: string, options?: O.DataWriteOptions): Promise<void> {
    await this.write(path, (this.files.get(path)?.data ?? '') + data, options);
  }
  async process(path: string, fn: (data: string) => string, options?: O.DataWriteOptions): Promise<string> {
    const next = fn(await this.read(path));
    await this.write(path, next, options);
    return next;
  }
  async mkdir(path: string): Promise<void> {
    this.ensureFolder(path);
  }
  async remove(path: string): Promise<void> {
    if (!this.files.delete(path)) throw enoent(path);
    this.onChange?.(path);
  }
  async trashSystem(): Promise<boolean> {
    return false;
  }
  async trashLocal(path: string): Promise<void> {
    await this.remove(path);
  }
  async rmdir(path: string, recursive: boolean): Promise<void> {
    const inside = (candidate: string): boolean => candidate === path || candidate.startsWith(`${path}/`);
    if (!recursive && [...this.files.keys()].some(inside)) throw Object.assign(new Error('ENOTEMPTY'), { code: 'ENOTEMPTY' });
    for (const file of [...this.files.keys()].filter(inside)) this.files.delete(file);
    for (const folder of [...this.folders].filter(inside)) this.folders.delete(folder);
    this.onChange?.(path);
  }
  async rename(from: string, to: string): Promise<void> {
    const file = this.files.get(from);
    if (!file) throw enoent(from);
    this.files.delete(from);
    this.ensureFolder(parentOf(to));
    this.files.set(to, file);
    this.onChange?.(from);
    this.onChange?.(to);
  }
  async copy(from: string, to: string): Promise<void> {
    const file = this.files.get(from);
    if (!file) throw enoent(from);
    this.files.set(to, { ...file });
    this.onChange?.(to);
  }
}

/** A `DataAdapter` over the real `ServerApi`, for the end-to-end run against a real server. */
export class ApiAdapter {
  basePath = 'vault';
  fs = { uri: typeof location === 'undefined' ? '' : location.origin };
  onChange: ((path: string) => void) | null = null;

  constructor(readonly api: ServerApi) {}

  prime(): void {}
  getName(): string {
    return 'vault';
  }
  getResourcePath(path: string): string {
    return this.api.fileUrl(path);
  }
  async exists(path: string): Promise<boolean> {
    return (await this.api.stat(path)) !== null;
  }
  stat(path: string): Promise<O.Stat | null> {
    return this.api.stat(path);
  }
  list(path: string): Promise<O.ListedFiles> {
    return this.api.list(path);
  }
  async read(path: string): Promise<string> {
    return (await this.api.readText(path)).data;
  }
  async readBinary(path: string): Promise<ArrayBuffer> {
    return (await this.api.readBinary(path)).data;
  }
  async write(path: string, data: string, options?: O.DataWriteOptions): Promise<void> {
    await this.api.write(path, data, { mtime: options?.mtime, ctime: options?.ctime });
  }
  async writeBinary(path: string, data: ArrayBuffer, options?: O.DataWriteOptions): Promise<void> {
    await this.api.write(path, data, { mtime: options?.mtime, ctime: options?.ctime });
  }
  async append(path: string, data: string, options?: O.DataWriteOptions): Promise<void> {
    await this.api.append(path, data, { mtime: options?.mtime });
  }
  async process(path: string, fn: (data: string) => string, options?: O.DataWriteOptions): Promise<string> {
    const next = fn(await this.read(path));
    await this.write(path, next, options);
    return next;
  }
  async mkdir(path: string): Promise<void> {
    await this.api.mkdir(path);
  }
  remove(path: string): Promise<void> {
    return this.api.remove(path);
  }
  async trashSystem(): Promise<boolean> {
    return false;
  }
  async trashLocal(path: string): Promise<void> {
    await this.api.trash(path);
  }
  rmdir(path: string, recursive: boolean): Promise<void> {
    return this.api.rmdir(path, recursive);
  }
  async rename(from: string, to: string): Promise<void> {
    await this.api.rename(from, to);
  }
  async copy(from: string, to: string): Promise<void> {
    await this.api.copy(from, to);
  }
}

const CONFIG_DEFAULTS: Record<string, unknown> = {
  theme: 'system',
  accentColor: '',
  cssTheme: '',
  enabledCssSnippets: [],
  showInlineTitle: true,
  showViewHeader: true,
  showRibbon: true,
  floatingNavigation: true,
  autoFullScreen: true,
  tabSize: 4,
  vimMode: false,
  openBehavior: '',
  interfaceFontFamily: '',
  textFontFamily: '',
  monospaceFontFamily: '',
  newFileLocation: 'root',
  newFileFolderPath: '/',
  attachmentFolderPath: '/',
  defaultViewMode: 'source',
  livePreview: true,
  promptDelete: true,
  trashOption: 'system',
  useMarkdownLinks: false,
  newLinkFormat: 'shortest',
  userIgnoreFilters: null,
  readableLineLength: true,
  spellcheck: true,
};

export class FakeVault extends Events {
  app: AnyApp;
  adapter: MemoryAdapter | ApiAdapter;
  name: string;
  configDir = '.obsidian';
  config: Record<string, unknown> = {};
  fileMap: Record<string, { path: string }> = {};
  files: Array<{ path: string; name: string; extension: string }> = [];
  /** Every key `setConfig` changed, in order. */
  configWrites: string[] = [];

  constructor(app: AnyApp, adapter: MemoryAdapter | ApiAdapter, name: string) {
    super();
    this.app = app;
    this.adapter = adapter;
    this.name = name;
    // `raw` fires for every change, own writes included (seams decision 13).
    adapter.onChange = (path) => this.trigger('raw', path);
    (app.events as ServerEvents | undefined)?.on?.('change', (change) => this.trigger('raw', change.path));
  }

  getName(): string {
    return this.name;
  }
  setConfigDir(configDir: string): void {
    this.configDir = configDir;
  }
  async loadConfig(): Promise<void> {
    const appearance = ((await this.readConfigJson('appearance')) ?? {}) as Record<string, unknown>;
    const app = ((await this.readConfigJson('app')) ?? {}) as Record<string, unknown>;
    this.config = { ...appearance, ...app };
  }
  populate(entries: TreeEntry[]): void {
    for (const entry of entries) {
      if (entry.type !== 'file') continue;
      const name = entry.path.slice(entry.path.lastIndexOf('/') + 1);
      const file = { path: entry.path, name, extension: name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '' };
      this.files.push(file);
      this.fileMap[entry.path] = file;
      this.trigger('create', file);
    }
  }
  getFiles(): unknown[] {
    return this.files.slice();
  }
  getMarkdownFiles(): unknown[] {
    return this.files.filter((file) => file.extension === 'md');
  }
  getRoot(): { path: string; children: unknown[] } {
    return { path: '/', children: this.files.slice() };
  }
  getAbstractFileByPath(path: string): unknown {
    return this.fileMap[path] ?? null;
  }
  getConfig(key: string): unknown {
    const value = Object.prototype.hasOwnProperty.call(this.config, key) ? this.config[key] : CONFIG_DEFAULTS[key];
    return value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value;
  }
  setConfig(key: string, value: unknown): void {
    if (this.config[key] === value) return;
    if (value === undefined) delete this.config[key];
    else this.config[key] = value;
    this.configWrites.push(key);
    this.trigger('config-changed', key);
  }
  getConfigFile(name: string): string {
    return `${this.configDir}/${name}.json`;
  }
  async readJson(path: string): Promise<unknown | null> {
    try {
      return JSON.parse(await this.adapter.read(path));
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') console.error(`Failed to read JSON from ${path}`, error);
      return null;
    }
  }
  async writeJson(path: string, data: unknown, options?: O.DataWriteOptions): Promise<void> {
    await this.adapter.write(path, JSON.stringify(data, null, 2), options);
  }
  readConfigJson(name: string): Promise<unknown | null> {
    return this.readJson(this.getConfigFile(name));
  }
  writeConfigJson(name: string, data: unknown): Promise<void> {
    return this.writeJson(this.getConfigFile(name), data);
  }
  async deleteConfigJson(name: string): Promise<void> {
    if (await this.adapter.exists(this.getConfigFile(name))) await this.adapter.remove(this.getConfigFile(name));
  }
  exists(path: string): Promise<boolean> {
    return this.adapter.exists(path);
  }
  readRaw(path: string): Promise<string> {
    return this.adapter.read(path);
  }
}

export class FakeRibbon {
  items: Array<{ id: string; icon: string; title: string; callback?: (evt: MouseEvent) => unknown; hidden: boolean; buttonEl?: HTMLElement }> = [];
  containerEl = createDiv('side-dock-ribbon mod-primary');
  ribbonItemsEl = this.containerEl.createDiv('side-dock-actions');
  ribbonSettingEl = this.containerEl.createDiv('side-dock-settings');

  addRibbonItemButton(id: string, icon: string, title: string, callback: (evt: MouseEvent) => unknown): HTMLElement {
    const buttonEl = this.ribbonItemsEl.createDiv({ cls: 'clickable-icon side-dock-ribbon-action', attr: { 'aria-label': title, 'data-tooltip-position': 'right' } });
    buttonEl.addEventListener('click', callback);
    this.items.push({ id, icon, title, callback, hidden: false, buttonEl });
    return buttonEl;
  }
  removeRibbonAction(id: string): void {
    const item = this.items.find((candidate) => candidate.id === id);
    if (!item) return;
    item.buttonEl?.remove();
    delete item.buttonEl;
    delete item.callback;
  }
}

export class FakeProtocolHandler extends Events {
  handlers = new Map<string, O.ObsidianProtocolHandler>();
  dispatched: O.ObsidianProtocolData[] = [];

  register(action: string, handler: O.ObsidianProtocolHandler): void {
    if (this.handlers.has(action)) throw new Error(`Action "${action}" is already registered as a handler.`);
    this.handlers.set(action, handler);
  }
  unregister(action: string, handler: O.ObsidianProtocolHandler): void {
    if (this.handlers.get(action) === handler) this.handlers.delete(action);
  }
  dispatch(params: O.ObsidianProtocolData): void {
    this.dispatched.push(params);
    this.handlers.get(params.action)?.(params);
  }
}

export class FakeEditorSuggestManager {
  suggests: unknown[] = ['built-in-1', 'built-in-2', 'built-in-3', 'built-in-4'];
  currentSuggest: unknown = null;
  constructor(_app?: AnyApp) {}
  addSuggest(suggest: unknown): void {
    this.suggests.push(suggest);
  }
  removeSuggest(suggest: unknown): void {
    this.suggests = this.suggests.filter((other) => other !== suggest);
  }
  trigger(): void {}
}

export class FakeWorkspace extends Events {
  app: AnyApp;
  containerEl: HTMLElement;
  editorSuggest: FakeEditorSuggestManager;
  leftRibbon = new FakeRibbon();
  rightRibbon = new FakeRibbon();
  leftSplit: any = null;
  rightSplit: any = null;
  rootSplit: any = null;
  floatingSplit: any = null;
  activeLeaf: any = null;
  activeTabGroup: any = null;
  layoutReady = false;
  onLayoutReadyCallbacks: Array<{ pluginId: string | null; callback: () => unknown }> | null = [];
  layoutReadyCallbacksDone: Promise<void> | null = null;
  hoverLinkSources: Record<string, O.HoverLinkSource> = {};
  editorExtensions: unknown[] = [];
  protocolHandler = new FakeProtocolHandler();
  _activeEditor: any = null;
  /** Counters and logs tests assert on. */
  updateOptionsCalls = 0;
  detachedTypes: string[] = [];
  openedLinks: string[] = [];
  /** Names of the events triggered, in order. */
  log: string[] = [];

  constructor(app: AnyApp, parts: { containerEl: HTMLElement; editorSuggest: FakeEditorSuggestManager }) {
    super();
    this.app = app;
    this.containerEl = parts.containerEl;
    this.editorSuggest = parts.editorSuggest;
  }

  trigger(name: string, ...data: unknown[]): void {
    this.log.push(name);
    super.trigger(name, ...data);
  }
  get activeEditor(): any {
    return this._activeEditor;
  }
  set activeEditor(value: any) {
    this._activeEditor = value;
  }
  onLayoutReady(callback: () => unknown): void {
    if (this.onLayoutReadyCallbacks === null) callback();
    else this.onLayoutReadyCallbacks.push({ pluginId: this.app.plugins?.loadingPluginId ?? null, callback });
  }
  registerHoverLinkSource(id: string, info: O.HoverLinkSource): void {
    this.hoverLinkSources[id] = info;
    this.trigger('hover-link-sources-changed');
  }
  unregisterHoverLinkSource(id: string): void {
    delete this.hoverLinkSources[id];
    this.trigger('hover-link-sources-changed');
  }
  registerEditorExtension(extension: unknown): void {
    this.editorExtensions.push(extension);
    this.updateOptions();
  }
  unregisterEditorExtension(extension: unknown): void {
    this.editorExtensions = this.editorExtensions.filter((other) => other !== extension);
    this.updateOptions();
  }
  updateOptions(): void {
    this.updateOptionsCalls++;
  }
  getLeavesOfType(): unknown[] {
    return [];
  }
  detachLeavesOfType(type: string): void {
    this.detachedTypes.push(type);
  }
  iterateAllLeaves(): void {}
  getActiveViewOfType(): null {
    return null;
  }
  getActiveFile(): null {
    return null;
  }
  async openLinkText(linktext: string): Promise<void> {
    this.openedLinks.push(linktext);
  }
  requestSaveLayout(): void {}
  async loadLayout(): Promise<void> {
    const side = (): { collapsed: boolean; toggle(): void } => ({
      collapsed: true,
      toggle() {
        this.collapsed = !this.collapsed;
      },
    });
    this.leftSplit = side();
    this.rightSplit = side();
    this.rootSplit = {};
    this.activeLeaf = { view: {} };
  }
  markLayoutReady(): void {
    this.layoutReady = true;
    this.trigger('layout-ready');
    const queue = this.onLayoutReadyCallbacks ?? [];
    this.onLayoutReadyCallbacks = null;
    this.layoutReadyCallbacksDone = (async () => {
      for (const { callback } of queue) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        try {
          callback();
        } catch (error) {
          console.error(error);
        }
      }
    })();
  }
}

export class FakeViewRegistry extends Events {
  viewByType: Record<string, O.ViewCreator> = {};
  typeByExtension: Record<string, string> = {};

  registerView(type: string, creator: O.ViewCreator): void {
    if (this.viewByType[type]) throw new Error(`Attempting to register an existing view type "${type}"`);
    this.viewByType[type] = creator;
    this.trigger('view-registered', type);
  }
  unregisterView(type: string): void {
    delete this.viewByType[type];
    this.trigger('view-unregistered', type);
  }
  registerExtensions(extensions: string[], type: string): void {
    for (const extension of extensions) {
      if (this.typeByExtension[extension]) throw new Error(`Attempting to register an existing file extension "${extension}"`);
      this.typeByExtension[extension] = type;
    }
    this.trigger('extensions-updated');
  }
  unregisterExtensions(extensions: string[]): void {
    for (const extension of extensions) delete this.typeByExtension[extension];
    this.trigger('extensions-updated');
  }
  getViewCreatorByType(type: string): O.ViewCreator | undefined {
    return this.viewByType[type];
  }
  getTypeByExtension(extension: string): string | undefined {
    return this.typeByExtension[extension];
  }
  isExtensionRegistered(extension: string): boolean {
    return extension in this.typeByExtension;
  }
}

export class FakeEmbedRegistry {
  embedByExtension: Record<string, unknown> = {};
}

export class FakeStatusBar {
  constructor(
    readonly app: AnyApp,
    readonly containerEl: HTMLElement,
  ) {}
  registerStatusBarItem(): HTMLElement {
    return this.containerEl.createDiv('status-bar-item');
  }
}

export class FakeMetadataCache extends Events {
  resolvedLinks: Record<string, unknown> = {};
  unresolvedLinks: Record<string, unknown> = {};
  initialized = false;
  constructor(readonly app: AnyApp) {
    super();
  }
  getFileCache(): null {
    return null;
  }
  async initialize(): Promise<void> {
    this.initialized = true;
  }
}

export class FakeMetadataTypeManager extends Events {
  properties: Record<string, { name: string; widget: string }> = {};
  assignedWidgets: Record<string, string> = {};
  registeredTypeWidgets: Record<string, unknown> = {};
  loaded = false;
  constructor(readonly app: AnyApp) {
    super();
  }
  getAllProperties(): Record<string, unknown> {
    return this.properties;
  }
  async load(): Promise<void> {
    this.loaded = true;
  }
}

export class FakeFoldManager {
  constructor(readonly app: AnyApp) {}
  load(): null {
    return null;
  }
  save(): void {}
}

class FakeSimple {
  containerEl = createDiv();
  constructor(readonly app?: AnyApp) {}
  update(): void {}
}

/** A `ServerApi` stand-in for unit tests: stored secrets and canned answers for proxied requests. */
export class FakeServerApi {
  clientId = 'test-client';
  secretStore: Record<string, string> = {};
  /** URL -> response body, or a status code; anything else answers 404. */
  routes: Record<string, string | number> = {};
  requested: string[] = [];

  fileUrl(path: string): string {
    return `/api/fs/file?path=${encodeURIComponent(path)}`;
  }
  eventsUrl(): string {
    return 'ws://test/api/events';
  }
  async health(): Promise<unknown> {
    return { ok: true, name: 'hakdoc', version: 'test', vault: '/vault', vaultName: 'Test vault', appId: 'feedfacefeedface' };
  }
  async secrets(): Promise<Record<string, string>> {
    return { ...this.secretStore };
  }
  async setSecret(id: string, value: string): Promise<void> {
    this.secretStore[id] = value;
  }
  async deleteSecret(id: string): Promise<void> {
    delete this.secretStore[id];
  }
  async request(request: { url: string }): Promise<{ status: number; headers: Record<string, string>; arrayBuffer: ArrayBuffer }> {
    this.requested.push(request.url);
    const route = this.routes[request.url];
    const status = typeof route === 'number' ? route : route === undefined ? 404 : 200;
    const body = typeof route === 'string' ? route : '';
    return { status, headers: {}, arrayBuffer: new TextEncoder().encode(body).buffer as ArrayBuffer };
  }
}

export interface FakePartsOptions {
  /** The adapter class to use; `MemoryAdapter` by default, `ApiAdapter` against a real server. */
  Adapter?: new (api: any) => MemoryAdapter | ApiAdapter;
  SettingModal: new (app: any) => unknown;
  builtins?: I.AppParts['builtins'];
  corePlugins?: I.InternalPluginDefinition[];
}

/** `AppParts` with the real plugin/ classes and fakes for everything the other owners build. */
export function createFakeParts(options: FakePartsOptions): I.AppParts {
  const constructors = {
    EmbedRegistry: FakeEmbedRegistry,
    ViewRegistry: FakeViewRegistry,
    Scope,
    Keymap,
    CommandManager,
    HotkeyManager,
    DragManager: FakeSimple,
    CustomCss,
    RenderContext: class {
      hoverPopover = null;
    },
    SecretStorage,
    AppCli,
    HttpAdapter: options.Adapter ?? MemoryAdapter,
    Vault: FakeVault,
    EditorSuggestManager: FakeEditorSuggestManager,
    Workspace: FakeWorkspace,
    FileManager: FakeSimple,
    StatusBar: FakeStatusBar,
    MetadataCache: FakeMetadataCache,
    MetadataTypeManager: FakeMetadataTypeManager,
    FoldManager: FakeFoldManager,
    InternalPluginManager,
    PluginManager,
    SettingModal: options.SettingModal,
    MobileToolbar: FakeSimple,
    MobileNavbar: FakeSimple,
    MobileTabSwitcher: FakeSimple,
    MobileQuickActions: FakeSimple,
  };
  return {
    constructors: constructors as unknown as I.AppConstructors,
    builtins: options.builtins ?? {},
    corePlugins: options.corePlugins ?? [],
  };
}
