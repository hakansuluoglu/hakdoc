// `app.vault`: the in-memory file tree over the HTTP adapter, the settings store, and the part of
// the client that keeps both in step with the server (design/architecture.md "Data flow").
//
// What this file must never do is replace a version of a note it has not seen. Every write of an
// existing file is sent against the modification time the content was based on; a refusal is either
// resolved without loss (the server already holds that content, or still holds the base content) or
// handed to the caller as a `VaultConflictError`.
import type * as O from 'obsidian';
import type { Stat, TreeEntry } from '../../server/api';
import type { VaultChangeEvent } from '../../server/events';
import { Events } from '../base/events';
import { debounce, normalizePath } from '../base/util';
import type { AppInternal } from '../internal';
import { CONFIG_DEFAULTS, DEFAULT_CONFIG_DIR, changedKeys, deepCopy, isValidConfigDir, mergeConfig, own, parseConfigObject, serializeConfig, splitConfig } from './config';
import { AdapterFailure, VaultConflictError, conflictStat, fsError, isConflict, isNotFound, isOffline } from './errors';
import { TAbstractFile, TFile, TFolder } from './files';
import type { AdapterSyncEvent, AdapterWriteOptions, HttpAdapter, WriteResult } from './http-adapter';
import type * as I from './internal';
import { ROOT_PATH, checkPath, isHiddenPath, isWithin, joinPath, parentPath, toServerPath } from './paths';
import { RemoteSync } from './remote';
import type { SyncHost } from './remote';
import { TextCache } from './text-cache';
import { sameBytes, toBytes } from './write-queue';

const CONFIG_SAVE_DELAY_MS = 1000;
const CONFIG_RELOAD_DELAY_MS = 500;
const PROCESS_RETRIES = 5;
const WRITE_RETRIES = 3;
/** Above this many paths that changed while a listing was on its way, a second listing is cheaper than single stats. */
const MAX_PATHS_TO_STAT = 64;
/** How long the stats of our own writes are remembered, to recognise their late echoes. */
const OWN_STAT_TTL_MS = 30_000;

type ConfigFile = 'app' | 'appearance';

interface OwnStat {
  mtime: number;
  size: number;
  at: number;
}

const hasOwn = Object.prototype.hasOwnProperty;

function toFileStats(stat: Stat, keepCtime?: number): O.FileStats {
  return { ctime: keepCtime ?? stat.ctime, mtime: stat.mtime, size: stat.size };
}

/** Characters that break links or the file system in an attachment name become spaces (vault-format §2.7). */
function sanitizeAttachmentName(name: string): string {
  return name
    .replace(/%%|\[\[|\]\]/g, ' ')
    .replace(/[:#|^\\\r\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 250);
}

export class Vault extends Events implements O.Vault, I.VaultInternal, I.VaultBoot {
  app: AppInternal;
  adapter: HttpAdapter;
  configDir: string;
  /** appearance.json overlaid by app.json. Read by `getConfig` through `this`, see seams §5. */
  config: I.VaultConfig;
  fileMap: Record<string, O.TAbstractFile>;
  isOnline: boolean;
  pendingWrites: number;
  /** Writes the server refused for good and that still sit in the queue. */
  failedWrites: number;
  /** Conflict copies made since this page loaded; a listener that subscribes late can still report them. */
  recentConflicts: I.VaultConflictInfo[];
  /** Saves the settings about a second after the last `setConfig`. */
  requestSaveConfig: O.Debouncer<[], void>;

  /** The text behind `cachedRead`. */
  textCache: TextCache;
  /** Applies what the server reports to the tree. */
  sync: RemoteSync;

  private name: string;
  private root: TFolder;
  /** Lower-cased path → entries with that path, for the case-insensitive lookup. */
  private lowerIndex: Map<string, TAbstractFile[]>;
  private populated: boolean;
  /** While true, change events are only noted as "look at this path again" (before `populate`, during a listing). */
  private buffering: boolean;
  private bufferedPaths: Set<string>;
  /** Paths local operations touched while a listing was on its way; the listing is not trusted for them. */
  private touched: Set<string>;
  /** Bumped per path on every change event, so a stat answer that was overtaken by an event is dropped. */
  private epochs: Map<string, number>;
  private locks: Map<string, Promise<void>>;
  private busy: Map<string, number>;
  /** Per path, how many local operations have finished; see `SyncHost.localEpoch`. */
  private localEpochs: Map<string, number>;
  private ownStats: Map<string, OwnStat[]>;
  private reconciling: Promise<void> | null;
  private reconcileAgain: boolean;
  /** The event socket opened after this vault was constructed and before the tree was populated. */
  private resyncAfterPopulate: boolean;
  private configDirty: Set<string>;
  /** Modification time of each settings file as this client last wrote or read it. */
  private configMtime: Record<ConfigFile, number>;
  private configSaving: Promise<void> | null;
  private reloadConfigSoon: O.Debouncer<[], void>;
  private disposers: Array<() => void>;

  constructor(app: AppInternal, adapter: I.HttpAdapter, name: string) {
    super();
    this.app = app;
    // The vault is written against the concrete adapter of this folder (queue, sync events).
    this.adapter = adapter as HttpAdapter;
    this.name = name;
    if (!this.adapter.basePath) this.adapter.basePath = name;
    this.config = {};
    this.configDir = this.readConfigDirOverride() ?? DEFAULT_CONFIG_DIR;
    this.fileMap = {};
    this.lowerIndex = new Map();
    this.root = new TFolder(this, ROOT_PATH);
    this.setEntry(this.root);
    this.isOnline = this.adapter.isOnline ?? true;
    this.pendingWrites = 0;
    this.failedWrites = 0;
    this.recentConflicts = [];
    this.textCache = new TextCache();
    this.populated = false;
    this.buffering = true;
    this.bufferedPaths = new Set();
    this.touched = new Set();
    this.epochs = new Map();
    this.locks = new Map();
    this.busy = new Map();
    this.localEpochs = new Map();
    this.ownStats = new Map();
    this.reconciling = null;
    this.reconcileAgain = false;
    this.resyncAfterPopulate = false;
    this.configDirty = new Set();
    this.configMtime = { app: 0, appearance: 0 };
    this.configSaving = null;
    this.disposers = [];
    this.requestSaveConfig = debounce(() => void this.saveConfig(), CONFIG_SAVE_DELAY_MS, true);
    this.reloadConfigSoon = debounce(() => void this.reloadConfig(), CONFIG_RELOAD_DELAY_MS, true);
    this.sync = new RemoteSync(this.createSyncHost());
    this.subscribe();
  }

  // -------------------------------------------------------------------------------------------
  // Public API: lookups
  // -------------------------------------------------------------------------------------------

  getName(): string {
    return this.name;
  }

  getAbstractFileByPath(path: string): O.TAbstractFile | null {
    return this.lookup(path);
  }

  getFileByPath(path: string): O.TFile | null {
    const entry = this.lookup(path);
    return entry instanceof TFile ? entry : null;
  }

  getFolderByPath(path: string): O.TFolder | null {
    const entry = this.lookup(path);
    return entry instanceof TFolder ? entry : null;
  }

  getAbstractFileByPathInsensitive(path: string): O.TAbstractFile | null {
    const exact = this.lookup(path);
    if (exact) return exact;
    return this.lowerIndex.get(path.toLowerCase())?.[0] ?? null;
  }

  getRoot(): O.TFolder {
    return this.root;
  }

  getAllLoadedFiles(): O.TAbstractFile[] {
    return Object.values(this.fileMap);
  }

  getAllFolders(includeRoot?: boolean): O.TFolder[] {
    const folders: O.TFolder[] = [];
    for (const entry of Object.values(this.fileMap)) {
      if (entry instanceof TFolder && (includeRoot || entry !== this.root)) folders.push(entry);
    }
    return folders;
  }

  getFiles(): O.TFile[] {
    const files: O.TFile[] = [];
    for (const entry of Object.values(this.fileMap)) if (entry instanceof TFile) files.push(entry);
    return files;
  }

  getMarkdownFiles(): O.TFile[] {
    const files: O.TFile[] = [];
    for (const entry of Object.values(this.fileMap)) if (entry instanceof TFile && entry.extension === 'md') files.push(entry);
    return files;
  }

  static recurseChildren(root: O.TFolder, cb: (file: O.TAbstractFile) => any): void {
    // Depth-first, the folder before its children; a copy of the list so the callback may change the tree.
    const stack: O.TAbstractFile[] = [root];
    while (stack.length > 0) {
      const entry = stack.pop()!;
      cb(entry);
      if (entry instanceof TFolder) stack.push(...entry.children.slice().reverse());
    }
  }

  getResourcePath(file: O.TFile): string {
    // The modification time makes the browser fetch a changed image again.
    return `${this.adapter.getResourcePath(file.path)}&v=${file.stat.mtime}`;
  }

  // -------------------------------------------------------------------------------------------
  // Public API: reading
  // -------------------------------------------------------------------------------------------

  async read(file: O.TFile): Promise<string> {
    const path = file.path;
    const epoch = this.epochs.get(path) ?? 0;
    try {
      const result = await this.adapter.readWithStat(path);
      this.textCache.set(path, result.stat.mtime, result.data);
      // The read may be the first sign of a change made elsewhere. It goes through the same door as
      // a change event, so `modify` fires; adjusting the stat quietly would swallow that event.
      // Not when an event about the path arrived meanwhile: that one is newer than this answer.
      const current = !result.queued && this.populated && !this.buffering && this.lookup(path) === (file as TFile) && (this.epochs.get(path) ?? 0) === epoch;
      if (current && !this.isBusy(path)) this.sync.apply(new Map([[path, result.stat]]));
      return result.data;
    } catch (error) {
      if (isOffline(error)) {
        const cached = this.textCache.get(path, file.stat.mtime) ?? this.textCache.peek(path)?.text;
        if (cached !== undefined) return cached;
      }
      throw error;
    }
  }

  async cachedRead(file: O.TFile): Promise<string> {
    const cached = this.textCache.get(file.path, file.stat.mtime);
    return cached !== undefined ? cached : this.read(file);
  }

  async readBinary(file: O.TFile): Promise<ArrayBuffer> {
    return (await this.adapter.readBinaryWithStat(file.path)).data;
  }

  // -------------------------------------------------------------------------------------------
  // Public API: creating
  // -------------------------------------------------------------------------------------------

  create(path: string, data: string, options?: O.DataWriteOptions): Promise<O.TFile> {
    return this.createFile(path, data, options);
  }

  createBinary(path: string, data: ArrayBuffer, options?: O.DataWriteOptions): Promise<O.TFile> {
    return this.createFile(path, data, options);
  }

  async createFolder(path: string): Promise<O.TFolder> {
    const normalized = normalizePath(path);
    checkPath(normalized);
    if (this.getAbstractFileByPathInsensitive(normalized)) throw new Error('Folder already exists.');
    return this.locked([normalized], async () => {
      await this.adapter.mkdir(normalized);
      if (isHiddenPath(normalized)) throw new Error(`Folder "${normalized}" was created but is hidden from the vault.`);
      const folder = this.ensureFolder(normalized);
      return folder;
    });
  }

  // -------------------------------------------------------------------------------------------
  // Public API: writing
  // -------------------------------------------------------------------------------------------

  modify(file: O.TFile, data: string, options?: I.VaultWriteOptions): Promise<void> {
    return this.locked([file.path], () => this.writeExisting(file as TFile, data, options));
  }

  modifyBinary(file: O.TFile, data: ArrayBuffer, options?: I.VaultWriteOptions): Promise<void> {
    return this.locked([file.path], () => this.writeExisting(file as TFile, data, options));
  }

  append(file: O.TFile, data: string, options?: O.DataWriteOptions): Promise<void> {
    return this.locked([file.path], async () => {
      const path = file.path;
      const before = this.textCache.get(path, file.stat.mtime);
      let result: WriteResult | undefined;
      try {
        result = (await this.adapter.append(path, data, options)) as unknown as WriteResult | undefined;
      } catch (error) {
        // Offline, an append can only be queued as a whole new version, and only if we hold the text.
        if (!isOffline(error) || before === undefined) throw error;
        await this.writeExisting(file as TFile, before + data, options);
        return;
      }
      const stat = result?.stat ?? (await this.statAfterWrite(path));
      // The server appended to whatever it held, which is not necessarily the text cached here.
      this.textCache.delete(path);
      this.finishWrite(file as TFile, stat, options);
    });
  }

  appendBinary(file: O.TFile, data: ArrayBuffer, options?: O.DataWriteOptions): Promise<void> {
    return this.locked([file.path], async () => {
      const path = file.path;
      const result = (await this.adapter.appendBinary(path, data, options)) as unknown as WriteResult | undefined;
      const stat = result?.stat ?? (await this.statAfterWrite(path));
      this.textCache.delete(path);
      this.finishWrite(file as TFile, stat, options);
    });
  }

  process(file: O.TFile, fn: (data: string) => string, options?: O.DataWriteOptions): Promise<string> {
    return this.locked([file.path], async () => {
      const target = file as TFile;
      for (let attempt = 0; ; attempt++) {
        const path = target.path;
        let text: string;
        let base: number;
        try {
          const current = await this.adapter.readWithStat(path);
          text = current.data;
          base = current.stat.mtime;
        } catch (error) {
          const cached = this.textCache.get(path, target.stat.mtime);
          if (!isOffline(error) || cached === undefined) throw error;
          text = cached;
          base = target.stat.mtime;
        }
        const next = fn(text);
        // Nothing to write: leave the file, and its modification time, alone.
        if (next === text) return next;
        try {
          const result = (await this.adapter.write(path, next, { ...options, ifMtime: base } as AdapterWriteOptions)) as unknown as WriteResult | undefined;
          const stat = result?.stat ?? (await this.statAfterWrite(path));
          this.textCache.set(path, stat.mtime, next);
          this.finishWrite(target, stat, options);
          return next;
        } catch (error) {
          if (!isConflict(error)) throw error;
          // The file changed between our read and our write: run the callback on the new version.
          if (attempt >= PROCESS_RETRIES) throw await this.surfaceConflict(target, base, conflictStat(error));
        }
      }
    });
  }

  // -------------------------------------------------------------------------------------------
  // Public API: moving and removing
  // -------------------------------------------------------------------------------------------

  async rename(file: O.TAbstractFile, newPath: string): Promise<void> {
    const entry = file as TAbstractFile;
    const target = normalizePath(newPath);
    checkPath(target);
    if (entry === this.root) throw new Error('Cannot rename the vault root.');
    if (target === entry.path) return;
    const occupant = this.getAbstractFileByPathInsensitive(target);
    if (occupant && occupant !== entry) throw new Error('Destination file already exists!');
    if (!isHiddenPath(target) && !(this.lookup(parentPath(target)) instanceof TFolder)) throw fsError('ENOENT', 'rename', target);
    if (entry instanceof TFolder && isWithin(target, entry.path)) throw new Error('Cannot move a folder into itself.');
    await this.locked([entry.path, target], async () => {
      const from = entry.path;
      if (from === target) return;
      const stat = (await this.adapter.rename(from, target)) as unknown as Stat | undefined;
      // The echo of this rename may have been applied while we waited for the answer.
      if (entry.deleted || entry.path !== from) return;
      if (isHiddenPath(target)) this.removeEntry(entry);
      else this.moveEntry(entry, target, stat ?? null);
    });
  }

  async delete(file: O.TAbstractFile, force?: boolean): Promise<void> {
    const entry = file as TAbstractFile;
    if (entry === this.root) throw new Error('Cannot delete the vault root.');
    await this.locked([entry.path], async () => {
      const path = entry.path;
      if (entry instanceof TFolder) {
        if (!force) await this.refuseHiddenChildren(entry);
        await this.ignoreMissing(this.adapter.rmdir(path, true));
      } else {
        await this.ignoreMissing(this.adapter.remove(path));
      }
      if (!entry.deleted) this.removeEntry(entry);
    });
  }

  async trash(file: O.TAbstractFile, system: boolean): Promise<void> {
    const entry = file as TAbstractFile;
    if (entry === this.root) throw new Error('Cannot delete the vault root.');
    await this.locked([entry.path], async () => {
      const path = entry.path;
      // There is no operating-system bin behind a server; `trashSystem` says so and the local one is used.
      if (!system || !(await this.adapter.trashSystem(path))) await this.adapter.trashLocal(path);
      if (!entry.deleted) this.removeEntry(entry);
    });
  }

  async copy<T extends O.TAbstractFile>(file: T, newPath: string): Promise<T> {
    const target = normalizePath(newPath);
    checkPath(target);
    if (this.getAbstractFileByPathInsensitive(target)) throw new Error('Destination file already exists!');
    if (isHiddenPath(target)) throw new Error(`Cannot copy to "${target}": hidden paths are not part of the vault.`);
    if (!(this.lookup(parentPath(target)) instanceof TFolder)) throw fsError('ENOENT', 'copyfile', target);
    const created = await this.locked([target], async () => {
      const stat = (await this.adapter.copy(file.path, target)) as unknown as Stat | undefined;
      if (file instanceof TFolder) return this.ensureFolder(target);
      const fileStat = stat ?? (await this.statAfterWrite(target));
      const cached = this.textCache.get(file.path, (file as unknown as TFile).stat.mtime);
      if (cached !== undefined) this.textCache.set(target, fileStat.mtime, cached);
      this.noteOwnStat(target, fileStat);
      return this.ensureFile(target, fileStat);
    });
    // A copied folder has as many entries as the original; the listing brings them in with their stats.
    if (file instanceof TFolder) await this.reconcile();
    return created as unknown as T;
  }

  // -------------------------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------------------------

  on(name: 'create', callback: (file: O.TAbstractFile) => any, ctx?: any): O.EventRef;
  on(name: 'modify', callback: (file: O.TAbstractFile) => any, ctx?: any): O.EventRef;
  on(name: 'delete', callback: (file: O.TAbstractFile) => any, ctx?: any): O.EventRef;
  on(name: 'rename', callback: (file: O.TAbstractFile, oldPath: string) => any, ctx?: any): O.EventRef;
  on(name: 'config-changed', callback: (key: string) => any, ctx?: any): O.EventRef;
  on(name: 'raw', callback: (path: string) => any, ctx?: any): O.EventRef;
  on(name: 'hakdoc:sync', callback: (state: I.VaultSyncState) => any, ctx?: any): O.EventRef;
  on(name: 'hakdoc:conflict', callback: (info: I.VaultConflictInfo) => any, ctx?: any): O.EventRef;
  on(name: 'hakdoc:write-failed', callback: (info: { path: string; code: string; message: string }) => any, ctx?: any): O.EventRef;
  on(name: string, callback: (...data: any[]) => any, ctx?: any): O.EventRef;
  on(name: string, callback: (...data: any[]) => any, ctx?: any): O.EventRef {
    return super.on(name, callback, ctx);
  }

  // -------------------------------------------------------------------------------------------
  // Boot
  // -------------------------------------------------------------------------------------------

  async loadConfig(): Promise<void> {
    // Edits a previous page could not send come first: reads below must already see them.
    try {
      await this.adapter.openQueue(`${this.app.appId}-hakdoc-writes`);
    } catch (error) {
      console.error('[hakdoc] could not open the offline write queue', error);
    }
    const appearance = await this.readConfigFile('appearance', true);
    const app = await this.readConfigFile('app', true);
    const legacy = app.object !== null && own(app.object, 'editorFontFamily');
    this.config = mergeConfig(appearance.object, app.object);
    if (legacy) this.configDirty.add('textFontFamily').add('editorFontFamily');
    if (!own(this.config, 'showRibbon')) {
      // Written out explicitly on first sight: off for a vault that had no config folder yet.
      const hadConfigDir = appearance.exists || app.exists || (await this.adapter.exists(this.configDir).catch(() => true));
      this.config.showRibbon = hadConfigDir;
      this.configDirty.add('showRibbon');
    }
    // Settings changed on this device that a previous page could not save (it was offline).
    this.restoreUnsavedConfig();
    if (this.configDirty.size > 0 && !appearance.failed && !app.failed) this.requestSaveConfig();
  }

  populate(entries: TreeEntry[]): void {
    for (const entry of entries) {
      if (isHiddenPath(entry.path)) continue;
      const existing = this.lookup(entry.path);
      if (existing) {
        // Created by a plugin during its `onload`; it already had its `create`.
        if (existing instanceof TFile && entry.type === 'file' && !this.adapter.queue.get(entry.path)) existing.stat = toFileStats(entry);
        continue;
      }
      if (entry.type === 'folder') this.ensureFolder(entry.path);
      else this.ensureFile(entry.path, entry);
    }
    // Edits and new files that never reached the server are part of what the user sees.
    for (const queued of this.adapter.queue.list()) {
      if (isHiddenPath(queued.path)) continue;
      const stat: Stat = { type: 'file', ctime: queued.ctime ?? queued.queuedAt, mtime: queued.mtime, size: toBytes(queued.data).length };
      const existing = this.lookup(queued.path);
      if (existing instanceof TFile) existing.stat = toFileStats(stat, existing.stat.ctime);
      else if (!existing) this.ensureFile(queued.path, stat);
    }
    this.populated = true;
    this.endBuffering();
    if (this.resyncAfterPopulate) {
      this.resyncAfterPopulate = false;
      void this.resynchronise();
    }
  }

  // -------------------------------------------------------------------------------------------
  // Settings (plugin-loader §6.10, vault-format §1.1-1.2)
  // -------------------------------------------------------------------------------------------

  getConfig<K extends keyof I.VaultConfig & string>(key: K): I.VaultConfig[K];
  getConfig(key: string): unknown;
  getConfig(key: string): unknown {
    // Through `this.config`, never a captured reference: Kanban calls this on a proxy with its own `config`.
    const config = this.config;
    if (config && hasOwn.call(config, key)) return deepCopy(config[key]);
    return hasOwn.call(CONFIG_DEFAULTS, key) ? deepCopy(CONFIG_DEFAULTS[key]) : undefined;
  }

  setConfig(key: string, value: unknown): void {
    const has = own(this.config, key);
    if (value === undefined) {
      if (!has) return;
      delete this.config[key];
    } else {
      if (has && this.config[key] === value) return;
      this.config[key] = value;
    }
    this.configDirty.add(key);
    this.rememberUnsavedConfig();
    this.requestSaveConfig();
    this.trigger('config-changed', key);
  }

  setConfigDir(configDir: string): void {
    const storage = this.localStorage();
    const key = `${this.app.appId}-config`;
    if (!isValidConfigDir(configDir)) {
      // Anything invalid clears the override; the default folder applies again.
      storage?.removeItem(key);
      this.configDir = DEFAULT_CONFIG_DIR;
      return;
    }
    storage?.setItem(key, JSON.stringify(configDir));
    this.configDir = configDir;
  }

  getConfigFile(name: string): string {
    return `${this.configDir}/${name}.json`;
  }

  readConfigJson(name: string): Promise<unknown | null> {
    return this.readJson(this.getConfigFile(name));
  }

  writeConfigJson(name: string, data: unknown, options?: unknown): Promise<void> {
    return this.writeJson(this.getConfigFile(name), data, options as O.DataWriteOptions | undefined);
  }

  async deleteConfigJson(name: string): Promise<void> {
    await this.ignoreMissing(this.adapter.remove(this.getConfigFile(name)));
  }

  readPluginData(path: string): Promise<unknown | null> {
    return this.readJson(path);
  }

  writePluginData(path: string, data: unknown, options?: unknown): Promise<void> {
    return this.writeJson(path, data, options as O.DataWriteOptions | undefined);
  }

  async readJson(path: string): Promise<unknown | null> {
    let text: string;
    try {
      text = await this.adapter.read(path);
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      console.error(`[hakdoc] failed to read JSON from ${path}`, error);
      return null;
    }
  }

  async writeJson(path: string, data: unknown, options?: O.DataWriteOptions): Promise<void> {
    // `JSON.stringify(undefined)` is `undefined`: that is written as an empty file, as observed.
    await this.adapter.write(path, JSON.stringify(data, null, 2) ?? '', options);
  }

  readRaw(path: string): Promise<string> {
    return this.adapter.read(path);
  }

  exists(path: string, sensitive?: boolean): Promise<boolean> {
    return this.adapter.exists(path, sensitive);
  }

  checkPath(path: string): boolean {
    checkPath(normalizePath(path));
    return true;
  }

  getAvailablePath(pathWithoutExtension: string, extension: string): string {
    const suffix = extension ? `.${extension}` : '';
    let candidate = `${pathWithoutExtension}${suffix}`;
    for (let n = 1; this.getAbstractFileByPathInsensitive(candidate); n++) candidate = `${pathWithoutExtension} ${n}${suffix}`;
    return candidate;
  }

  async getAvailablePathForAttachments(basename: string, extension: string, sourceFile: O.TFile | null): Promise<string> {
    const setting = String(this.getConfig('attachmentFolderPath') ?? '/');
    const sourceFolder = sourceFile?.parent?.path ?? ROOT_PATH;
    let folder: string;
    if (setting === '.' || setting === './') folder = sourceFolder;
    else if (setting.startsWith('./')) folder = normalizePath(joinPath(sourceFolder, setting.slice(2)));
    else folder = normalizePath(setting);
    if (folder !== ROOT_PATH && !this.lookup(folder)) {
      try {
        await this.createFolder(folder);
      } catch (error) {
        // Somebody else created it in the meantime; anything else is a real failure.
        if (!this.lookup(folder)) throw error;
      }
    }
    return this.getAvailablePath(joinPath(folder, sanitizeAttachmentName(basename)), extension);
  }

  /** Writes the settings now. Reads the files first, so a setting another device changed is kept. */
  saveConfig(): Promise<void> {
    if (this.configSaving) return this.configSaving.then(() => this.saveConfig());
    const run = this.saveConfigNow().finally(() => {
      if (this.configSaving === run) this.configSaving = null;
    });
    this.configSaving = run;
    return run;
  }

  // -------------------------------------------------------------------------------------------
  // Synchronisation with the server
  // -------------------------------------------------------------------------------------------

  /**
   * Compares the tree with a fresh listing from the server and applies the differences with the same
   * events a local change fires. Runs after every reconnect; safe to call at any time.
   */
  reconcile(): Promise<void> {
    if (this.reconciling) {
      this.reconcileAgain = true;
      return this.reconciling;
    }
    const run = (async () => {
      try {
        do {
          this.reconcileAgain = false;
          this.buffering = true;
          this.touched.clear();
          // Operations already under way may or may not be in the listing: their own result decides.
          for (const key of this.busy.keys()) this.touched.add(key);
          let entries: TreeEntry[];
          try {
            entries = await this.adapter.api.tree();
          } catch (error) {
            if (!isOffline(error)) console.error('[hakdoc] could not list the vault', error);
            break;
          }
          if (this.populated) this.applyListing(entries);
        } while (this.reconcileAgain);
      } finally {
        // In the same step that decided not to go round again, so a later call starts a new run.
        this.reconciling = null;
        if (this.populated) this.endBuffering();
      }
    })();
    this.reconciling = run;
    return run;
  }

  /** Stops timers and listeners; for tests and for tearing the app down. */
  dispose(): void {
    for (const dispose of this.disposers.splice(0)) dispose();
    this.requestSaveConfig.cancel();
    this.reloadConfigSoon.cancel();
    this.sync.dispose();
    this.adapter.dispose?.();
  }

  // -------------------------------------------------------------------------------------------
  // Internals: the tree
  // -------------------------------------------------------------------------------------------

  private lookup(path: string): TAbstractFile | null {
    return hasOwn.call(this.fileMap, path) ? (this.fileMap[path] as TAbstractFile) : null;
  }

  private setEntry(entry: TAbstractFile): void {
    // defineProperty: assigning a key such as `__proto__` would not create an own property.
    Object.defineProperty(this.fileMap, entry.path, { value: entry, enumerable: true, writable: true, configurable: true });
    const lower = entry.path.toLowerCase();
    const list = this.lowerIndex.get(lower);
    if (list) list.push(entry);
    else this.lowerIndex.set(lower, [entry]);
  }

  private unsetEntry(entry: TAbstractFile, path: string): void {
    if (this.lookup(path) === entry) delete this.fileMap[path];
    const lower = path.toLowerCase();
    const list = this.lowerIndex.get(lower)?.filter((other) => other !== entry);
    if (list && list.length > 0) this.lowerIndex.set(lower, list);
    else this.lowerIndex.delete(lower);
  }

  private attach(entry: TAbstractFile, parent: TFolder): void {
    entry.parent = parent;
    parent.children.push(entry);
    this.setEntry(entry);
  }

  private detach(entry: TAbstractFile): void {
    const parent = entry.parent as TFolder | null;
    if (parent) {
      const index = parent.children.indexOf(entry);
      if (index !== -1) parent.children.splice(index, 1);
    }
    entry.parent = null;
  }

  /** The folder at `path`, created together with missing parents (each fires `create`). */
  private ensureFolder(path: string): TFolder {
    if (path === ROOT_PATH || path === '') return this.root;
    const existing = this.lookup(path);
    if (existing instanceof TFolder) return existing;
    if (existing) this.removeEntry(existing);
    const parent = this.ensureFolder(parentPath(path));
    const folder = new TFolder(this, path);
    this.attach(folder, parent);
    this.trigger('create', folder);
    return folder;
  }

  /** The file at `path` with `stat`; fires `create` if it was not in the tree, `modify` if its stat differs. */
  private ensureFile(path: string, stat: Stat): TFile {
    const existing = this.lookup(path);
    if (existing instanceof TFile) {
      if (existing.stat.mtime !== stat.mtime || existing.stat.size !== stat.size) {
        existing.stat = toFileStats(stat, existing.stat.ctime);
        this.trigger('modify', existing);
      }
      return existing;
    }
    if (existing) this.removeEntry(existing);
    const parent = this.ensureFolder(parentPath(path));
    const file = new TFile(this, path);
    file.stat = toFileStats(stat);
    this.attach(file, parent);
    this.trigger('create', file);
    return file;
  }

  /** Removes an entry and everything below it; `delete` fires for the deepest entries first. */
  private removeEntry(entry: TAbstractFile): void {
    if (entry === this.root || entry.deleted) return;
    if (entry instanceof TFolder) {
      for (const child of entry.children.slice()) this.removeEntry(child as TAbstractFile);
    }
    this.detach(entry);
    this.unsetEntry(entry, entry.path);
    entry.deleted = true;
    this.textCache.delete(entry.path);
    this.ownStats.delete(entry.path);
    this.trigger('delete', entry);
  }

  /** Moves an entry (and what is below it) to `newPath`; `rename` fires for it and then for each descendant. */
  private moveEntry(entry: TAbstractFile, newPath: string, stat: Stat | null): void {
    const oldPath = entry.path;
    if (oldPath === newPath) return;
    const occupant = this.lookup(newPath);
    if (occupant && occupant !== entry) this.removeEntry(occupant);
    const newParent = this.ensureFolder(parentPath(newPath));
    const moved: Array<[TAbstractFile, string]> = [];
    const collect = (node: TAbstractFile): void => {
      moved.push([node, node.path]);
      if (node instanceof TFolder) for (const child of node.children) collect(child as TAbstractFile);
    };
    collect(entry);
    this.detach(entry);
    for (const [node, from] of moved) {
      this.unsetEntry(node, from);
      node.setPath(newPath + from.slice(oldPath.length));
    }
    entry.parent = newParent;
    newParent.children.push(entry);
    for (const [node] of moved) this.setEntry(node);
    this.textCache.rename(oldPath, newPath);
    for (const [, from] of moved) {
      const stats = this.ownStats.get(from);
      if (!stats) continue;
      this.ownStats.delete(from);
      this.ownStats.set(newPath + from.slice(oldPath.length), stats);
    }
    if (entry instanceof TFile && stat && (entry.stat.mtime !== stat.mtime || entry.stat.size !== stat.size)) {
      entry.stat = toFileStats(stat, entry.stat.ctime);
    }
    for (const [node, from] of moved) this.trigger('rename', node, from);
  }

  // -------------------------------------------------------------------------------------------
  // Internals: local writes
  // -------------------------------------------------------------------------------------------

  private async createFile(path: string, data: string | ArrayBuffer, options?: O.DataWriteOptions): Promise<O.TFile> {
    const normalized = normalizePath(path);
    checkPath(normalized);
    // Case-insensitive on purpose: the same folder is opened on file systems that fold case.
    if (this.getAbstractFileByPathInsensitive(normalized)) throw new Error('File already exists.');
    const hidden = isHiddenPath(normalized);
    if (!hidden && !(this.lookup(parentPath(normalized)) instanceof TFolder)) throw fsError('ENOENT', 'open', normalized);
    return this.locked([normalized], async () => {
      let result: WriteResult | undefined;
      try {
        // "Must not exist": another device may have created the same path a moment ago.
        const writeOptions: AdapterWriteOptions = { ...options, ifMtime: 0 };
        result = (await (typeof data === 'string'
          ? this.adapter.write(normalized, data, writeOptions)
          : this.adapter.writeBinary(normalized, data, writeOptions))) as unknown as WriteResult | undefined;
      } catch (error) {
        if (!isConflict(error)) throw error;
        const current = conflictStat(error);
        if (current && !hidden) this.sync.apply(new Map([[normalized, current]]));
        throw new Error('File already exists.');
      }
      // As observed: a dot path is written, but the file never enters the tree, so the call fails.
      if (hidden) throw new Error(`File "${normalized}" was created but is hidden from the vault.`);
      const stat = result?.stat ?? (await this.statAfterWrite(normalized));
      if (typeof data === 'string') this.textCache.set(normalized, stat.mtime, data);
      this.noteOwnStat(normalized, stat);
      return this.ensureFile(normalized, options?.ctime !== undefined ? { ...stat, ctime: options.ctime } : stat);
    });
  }

  /** `modify` / `modifyBinary`, inside the path's lock. */
  private async writeExisting(file: TFile, data: string | ArrayBuffer, options?: I.VaultWriteOptions): Promise<void> {
    const path = file.path;
    const isText = typeof data === 'string';
    let base = options?.ifMtime ?? file.stat.mtime;
    for (let attempt = 0; ; attempt++) {
      try {
        const writeOptions: AdapterWriteOptions = { mtime: options?.mtime, ctime: options?.ctime, ifMtime: base };
        const result = (await (isText ? this.adapter.write(path, data, writeOptions) : this.adapter.writeBinary(path, data, writeOptions))) as unknown as
          | WriteResult
          | undefined;
        const stat = result?.stat ?? (await this.statAfterWrite(path));
        if (isText) this.textCache.set(path, stat.mtime, data);
        else this.textCache.delete(path);
        this.finishWrite(file, stat, options);
        return;
      } catch (error) {
        if (!isConflict(error)) throw error;
        const current = conflictStat(error);
        // Deleted on the server while we hold content for it: the content wins and the file returns.
        if (current === null && attempt < WRITE_RETRIES) {
          base = 0;
          continue;
        }
        const retryBase = attempt < WRITE_RETRIES ? await this.harmlessConflict(path, data, base) : undefined;
        if (retryBase === 'written') {
          const stat = await this.statAfterWrite(path);
          if (isText) this.textCache.set(path, stat.mtime, data);
          this.finishWrite(file, stat, options);
          return;
        }
        if (typeof retryBase === 'number') {
          base = retryBase;
          continue;
        }
        throw await this.surfaceConflict(file, base, current);
      }
    }
  }

  /**
   * Looks at what the server holds after it refused a write. `'written'`: it already holds exactly
   * our content (an earlier answer was lost). A number: it holds the very text our content was based
   * on, only with another modification time, so writing against that time loses nothing.
   * `undefined`: somebody else's content — a real conflict.
   */
  private async harmlessConflict(path: string, data: string | ArrayBuffer, base: number): Promise<'written' | number | undefined> {
    try {
      const server = await this.adapter.api.readBinary(toServerPath(path));
      const serverBytes = new Uint8Array(server.data);
      if (sameBytes(serverBytes, toBytes(data))) return 'written';
      const baseText = this.textCache.get(path, base);
      if (baseText !== undefined && sameBytes(serverBytes, toBytes(baseText))) return server.mtime;
    } catch {
      // Unreadable right now: treat it as a conflict rather than guess.
    }
    return undefined;
  }

  /** Brings the tree up to the server's version of a file whose write was refused and builds the error for the caller. */
  private async surfaceConflict(file: TFile, base: number, current: Stat | null | undefined): Promise<VaultConflictError> {
    const path = file.path;
    let stat = current;
    if (stat === undefined) stat = await this.adapter.stat(path).catch(() => null);
    // Not through the usual door: this path is locked by the very write that failed.
    if (stat && this.lookup(path) === file && (file.stat.mtime !== stat.mtime || file.stat.size !== stat.size)) {
      file.stat = toFileStats(stat, file.stat.ctime);
      this.trigger('modify', file);
    }
    return new VaultConflictError(path, base, stat ?? null);
  }

  /** Records the result of a local write in the tree and announces it. */
  private finishWrite(file: TFile, stat: Stat, options?: O.DataWriteOptions): void {
    this.noteOwnStat(file.path, stat);
    if (file.deleted) {
      // The file had left the tree (deleted elsewhere) and our write brought it back.
      this.ensureFile(file.path, stat);
      return;
    }
    // The server's creation time is the time of the last atomic replace; the tree keeps the first one it saw.
    file.stat = toFileStats(stat, options?.ctime ?? file.stat.ctime);
    this.trigger('modify', file);
  }

  /** For a write whose result a patched adapter method swallowed. */
  private async statAfterWrite(path: string): Promise<Stat> {
    const stat = await this.adapter.stat(path);
    if (!stat) throw fsError('ENOENT', 'stat', path);
    return stat as Stat;
  }

  private async refuseHiddenChildren(folder: TFolder): Promise<void> {
    const folders: TFolder[] = [];
    Vault.recurseChildren(folder, (entry) => {
      if (entry instanceof TFolder) folders.push(entry);
    });
    for (const each of folders) {
      const listing = await this.adapter.list(each.path);
      const hiddenChild = [...listing.files, ...listing.folders].find((child) => child.slice(child.lastIndexOf('/') + 1).startsWith('.'));
      if (hiddenChild) throw new AdapterFailure('ENOTEMPTY', `ENOTEMPTY: directory not empty (hidden files), rmdir '${folder.path}'`, folder.path);
    }
  }

  private async ignoreMissing(operation: Promise<unknown>): Promise<void> {
    try {
      await operation;
    } catch (error) {
      // Already gone on the server: the goal is reached.
      if (!isNotFound(error)) throw error;
    }
  }

  /**
   * Runs `task` once every earlier operation on the same paths has settled. While it runs, what the
   * server reports about those paths waits, so the operation's own result is applied first.
   */
  private locked<T>(paths: string[], task: () => Promise<T>): Promise<T> {
    const keys = [...new Set(paths)];
    const before = keys.map((key) => this.locks.get(key));
    for (const key of keys) {
      this.busy.set(key, (this.busy.get(key) ?? 0) + 1);
      if (this.buffering) this.touched.add(key);
    }
    const release = (): void => {
      for (const key of keys) {
        const count = (this.busy.get(key) ?? 1) - 1;
        if (count > 0) this.busy.set(key, count);
        else this.busy.delete(key);
        this.localEpochs.set(key, (this.localEpochs.get(key) ?? 0) + 1);
        if (this.buffering) this.touched.add(key);
      }
      // What the server reported about these paths meanwhile can be applied now.
      this.sync.run();
    };
    // The bookkeeping is part of the returned promise, so it is done before the caller continues.
    const run = Promise.all(before)
      .then(task)
      .then(
        (value) => {
          release();
          return value;
        },
        (error: unknown) => {
          release();
          throw error;
        },
      );
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    for (const key of keys) this.locks.set(key, settled);
    void settled.then(() => {
      for (const key of keys) if (this.locks.get(key) === settled) this.locks.delete(key);
    });
    return run;
  }

  private isBusy(path: string): boolean {
    if (this.busy.size === 0) return false;
    for (const key of this.busy.keys()) if (isWithin(path, key)) return true;
    return false;
  }

  private noteOwnStat(path: string, stat: Stat): void {
    const now = Date.now();
    const list = (this.ownStats.get(path) ?? []).filter((entry) => now - entry.at < OWN_STAT_TTL_MS);
    list.push({ mtime: stat.mtime, size: stat.size, at: now });
    this.ownStats.set(path, list.slice(-16));
    if (this.ownStats.size > 2000) {
      for (const [key, entries] of this.ownStats) {
        if (entries.every((entry) => now - entry.at >= OWN_STAT_TTL_MS)) this.ownStats.delete(key);
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Internals: what the server reports
  // -------------------------------------------------------------------------------------------

  private createSyncHost(): SyncHost {
    return {
      lookup: (path) => this.lookup(path),
      files: () => this.getFiles() as TFile[],
      hasFileLike: (stat) => {
        // Called for every reported new file: no intermediate array.
        for (const path in this.fileMap) {
          const entry = this.fileMap[path];
          if (entry instanceof TFile && entry.stat.mtime === stat.mtime && entry.stat.size === stat.size) return true;
        }
        return false;
      },
      isBusy: (path) => this.isBusy(path),
      hasQueuedWrite: (path) => this.adapter.queue?.get(path) !== undefined,
      isStaleOwnStat: (path, stat) => {
        const list = this.ownStats.get(path);
        if (!list) return false;
        const now = Date.now();
        // Any of our own recent versions except the latest: its echo was overtaken by a newer write of ours.
        return list.slice(0, -1).some((entry) => entry.mtime === stat.mtime && entry.size === stat.size && now - entry.at < OWN_STAT_TTL_MS);
      },
      createEntry: (path, stat) => {
        if (stat.type === 'folder') this.ensureFolder(path);
        else this.ensureFile(path, stat);
      },
      modifyFile: (file, stat) => {
        file.stat = toFileStats(stat, file.stat.ctime);
        this.trigger('modify', file);
      },
      deleteEntry: (entry) => this.removeEntry(entry),
      renameEntry: (entry, newPath, stat) => this.moveEntry(entry, newPath, stat),
      localEpoch: (path) => this.localEpochs.get(path) ?? 0,
      recheck: (path) => void this.refreshPaths([path]),
    };
  }

  private subscribe(): void {
    const events = this.app.events;
    if (events) {
      this.disposers.push(
        events.on('change', (change) => this.onServerChange(change)),
        events.on('open', () => {
          this.adapter.setOnline(true);
          void this.adapter.flush();
          // Whatever happened while the socket was not open was not reported: compare with the
          // server. That includes a first connection that completes only now, after the tree
          // listing was requested.
          if (this.populated) void this.resynchronise();
          else this.resyncAfterPopulate = true;
        }),
        // The socket closing does not prove the server is gone; ask it.
        events.on('close', () => void this.adapter.probe()),
      );
    }
    this.disposers.push(this.adapter.onSync((event) => this.onAdapterSync(event)));
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const wake = (): void => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        // A phone coming back from sleep: reconnect now instead of waiting out the backoff.
        events?.nudge?.();
        if (!this.adapter.isOnline || this.adapter.pendingWrites > 0) void this.adapter.probe().then((online) => {
            if (online) void this.adapter.flush();
          });
      };
      const page = typeof document !== 'undefined' ? document : null;
      window.addEventListener('online', wake);
      page?.addEventListener('visibilitychange', wake);
      this.disposers.push(() => {
        window.removeEventListener('online', wake);
        page?.removeEventListener('visibilitychange', wake);
      });
    }
  }

  private onServerChange(change: VaultChangeEvent): void {
    const path = change.path;
    this.adapter.noteChange(path);
    this.noteConfigFileChange(path, change.stat?.mtime);
    // For every change, dot paths and our own writes included (seams Decision 13).
    this.trigger('raw', path);
    if (isHiddenPath(path)) return;
    this.epochs.set(path, (this.epochs.get(path) ?? 0) + 1);
    if (this.buffering) {
      this.bufferedPaths.add(path);
      return;
    }
    if (change.event === 'delete') this.sync.note(path, null);
    else if (change.stat) this.sync.note(path, change.stat);
    else void this.refreshPaths([path]);
  }

  private onAdapterSync(event: AdapterSyncEvent): void {
    switch (event.type) {
      case 'online':
        this.publishSyncState();
        // Settings changed while the server was away can be merged and saved now.
        if (event.online && this.configDirty.size > 0) this.requestSaveConfig();
        break;
      case 'queue':
        this.publishSyncState();
        break;
      case 'flushed':
        this.noteOwnStat(event.path, event.stat);
        if (isHiddenPath(event.path)) break;
        // Before the tree exists (or during a listing) the path is looked at again afterwards.
        if (this.buffering) this.bufferedPaths.add(event.path);
        else {
          const file = this.lookup(event.path);
          if (file instanceof TFile && file.stat.mtime === event.stat.mtime && file.stat.size === event.stat.size) break;
          this.sync.apply(new Map([[event.path, event.stat]]));
        }
        break;
      case 'conflict':
        this.publishSyncState();
        if (this.buffering && !isHiddenPath(event.path)) {
          this.bufferedPaths.add(event.path).add(event.conflictPath);
        } else if (this.populated && !isHiddenPath(event.path)) {
          // The note shows the server's version again; the unsent edit is a new file beside it.
          this.textCache.delete(event.path);
          this.sync.apply(
            new Map([
              [event.path, event.stat],
              [event.conflictPath, event.conflictStat],
            ]),
          );
        }
        this.recentConflicts.push({ path: event.path, conflictPath: event.conflictPath });
        this.trigger('hakdoc:conflict', { path: event.path, conflictPath: event.conflictPath });
        break;
      case 'failed':
        this.publishSyncState();
        this.trigger('hakdoc:write-failed', { path: event.path, code: event.error.code, message: event.error.message });
        break;
    }
  }

  private publishSyncState(): void {
    const online = this.adapter.isOnline;
    const pending = this.adapter.queue.pendingCount;
    const failed = this.adapter.queue.failedCount;
    if (online === this.isOnline && pending === this.pendingWrites && failed === this.failedWrites) return;
    this.isOnline = online;
    this.pendingWrites = pending;
    this.failedWrites = failed;
    this.trigger('hakdoc:sync', { online, pending, failed });
  }

  /** After a reconnect: changes were missed, in the tree and in the config folder. */
  private async resynchronise(): Promise<void> {
    await this.reconcile();
    await this.reloadConfig();
    await this.announceConfigFolder();
  }

  private applyListing(entries: TreeEntry[]): void {
    this.sync.clear();
    const states = new Map<string, Stat | null>();
    const seen = new Set<string>();
    for (const entry of entries) {
      if (isHiddenPath(entry.path)) continue;
      seen.add(entry.path);
      if (this.isTouched(entry.path)) continue;
      const existing = this.lookup(entry.path);
      const differs =
        !existing ||
        existing instanceof TFolder !== (entry.type === 'folder') ||
        (existing instanceof TFile && (existing.stat.mtime !== entry.mtime || existing.stat.size !== entry.size));
      if (differs) states.set(entry.path, { type: entry.type, ctime: entry.ctime, mtime: entry.mtime, size: entry.size });
    }
    for (const path of Object.keys(this.fileMap)) {
      if (path === ROOT_PATH || seen.has(path) || this.isTouched(path)) continue;
      states.set(path, null);
    }
    this.sync.apply(states);
  }

  private isTouched(path: string): boolean {
    if (this.touched.size === 0) return false;
    for (const key of this.touched) if (isWithin(path, key) || isWithin(key, path)) return true;
    return false;
  }

  /** Leaves buffering mode and looks again at every path an event mentioned meanwhile. */
  private endBuffering(): void {
    this.buffering = false;
    this.touched.clear();
    const paths = [...this.bufferedPaths];
    this.bufferedPaths.clear();
    if (paths.length === 0) return;
    if (paths.length > MAX_PATHS_TO_STAT) void this.reconcile();
    else void this.refreshPaths(paths);
  }

  /** Asks the server for the current state of some paths and applies it, unless an event overtook the answer. */
  private async refreshPaths(paths: string[]): Promise<void> {
    const epochs = new Map(paths.map((path) => [path, this.epochs.get(path) ?? 0]));
    const states = new Map<string, Stat | null>();
    await Promise.all(
      paths.map(async (path) => {
        try {
          const stat = await this.adapter.api.stat(toServerPath(path));
          if ((this.epochs.get(path) ?? 0) === epochs.get(path)) states.set(path, stat);
        } catch {
          // Unreachable: the listing after the reconnect covers it.
        }
      }),
    );
    if (this.buffering) {
      // A listing started meanwhile; it will supersede these answers.
      for (const path of states.keys()) this.bufferedPaths.add(path);
      return;
    }
    this.sync.apply(states);
  }

  // -------------------------------------------------------------------------------------------
  // Internals: settings
  // -------------------------------------------------------------------------------------------

  private localStorage(): Storage | null {
    try {
      return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      return null;
    }
  }

  private readConfigDirOverride(): string | null {
    const appId = this.app?.appId;
    if (!appId) return null;
    try {
      const raw = this.localStorage()?.getItem(`${appId}-config`);
      if (!raw) return null;
      const value: unknown = JSON.parse(raw);
      return isValidConfigDir(value) ? value : null;
    } catch {
      return null;
    }
  }

  private async readConfigFile(
    which: ConfigFile,
    usePrimed: boolean,
  ): Promise<{ object: Record<string, unknown> | null; text: string | null; mtime: number; exists: boolean; failed: boolean }> {
    const path = this.getConfigFile(which);
    try {
      const result = await this.adapter.readWithStat(path, usePrimed);
      this.configMtime[which] = result.stat.mtime;
      return { object: parseConfigObject(result.data, path), text: result.data, mtime: result.stat.mtime, exists: true, failed: false };
    } catch (error) {
      if (isNotFound(error)) {
        this.configMtime[which] = 0;
        return { object: null, text: null, mtime: 0, exists: false, failed: false };
      }
      // Not "missing" but "unknown": nothing may be written on the strength of this.
      if (!isOffline(error)) console.error(`[hakdoc] could not read ${path}`, error);
      return { object: null, text: null, mtime: 0, exists: false, failed: true };
    }
  }

  /** Replaces the store with what the files hold, keeping local changes that are not saved yet. Returns the keys that changed. */
  private adoptConfig(appearance: Record<string, unknown> | null, app: Record<string, unknown> | null): string[] {
    const next = mergeConfig(appearance, app);
    if (!own(next, 'showRibbon')) next.showRibbon = own(this.config, 'showRibbon') ? this.config.showRibbon : true;
    for (const key of this.configDirty) {
      if (own(this.config, key)) next[key] = this.config[key];
      else delete next[key];
    }
    const changed = changedKeys(this.config, next);
    // In place: plugins and the editor hold on to the object.
    for (const key of Object.keys(this.config)) if (!own(next, key)) delete this.config[key];
    Object.assign(this.config, next);
    return changed;
  }

  /** Re-reads both settings files and announces every key another device changed. */
  private async reloadConfig(): Promise<void> {
    const appearance = await this.readConfigFile('appearance', false);
    const app = await this.readConfigFile('app', false);
    if (appearance.failed || app.failed) return;
    for (const key of this.adoptConfig(appearance.object, app.object)) this.trigger('config-changed', key);
  }

  private async saveConfigNow(): Promise<void> {
    if (this.configDirty.size === 0) return;
    for (let attempt = 0; attempt < 4; attempt++) {
      const appearance = await this.readConfigFile('appearance', false);
      const app = await this.readConfigFile('app', false);
      if (appearance.failed || app.failed) {
        // Without the files' current content a write could wipe what another device saved. The
        // changes stay in memory (and in localStorage, for a reload) until the files can be read:
        // offline that is the next time the server answers, otherwise soon.
        if (this.adapter.isOnline) this.requestSaveConfig();
        return;
      }
      const saving = [...this.configDirty];
      // Settings changed on another device since we last looked are adopted, not overwritten.
      for (const key of this.adoptConfig(appearance.object, app.object)) this.trigger('config-changed', key);
      const parts = splitConfig(this.config);
      try {
        for (const [which, current] of [['appearance', appearance], ['app', app]] as const) {
          const text = serializeConfig(parts[which]);
          if (current.text === text) continue;
          // Tied to the version just read: if another device saves in between, we merge again.
          const result = (await this.adapter.write(this.getConfigFile(which), text, { ifMtime: current.mtime } as AdapterWriteOptions)) as unknown as
            | WriteResult
            | undefined;
          if (result?.stat) this.configMtime[which] = result.stat.mtime;
        }
        for (const key of saving) this.configDirty.delete(key);
        this.rememberUnsavedConfig();
        return;
      } catch (error) {
        if (!isConflict(error)) {
          console.error('[hakdoc] could not save the settings', error);
          this.requestSaveConfig();
          return;
        }
      }
    }
    this.requestSaveConfig();
  }

  /** Keeps the settings that are changed but not saved in localStorage, so a reload while offline does not drop them. */
  private rememberUnsavedConfig(): void {
    const storage = this.localStorage();
    const appId = this.app?.appId;
    if (!storage || !appId) return;
    const key = `${appId}-hakdoc-unsaved-config`;
    try {
      if (this.configDirty.size === 0) {
        storage.removeItem(key);
        return;
      }
      const set: Record<string, unknown> = {};
      const removed: string[] = [];
      for (const name of this.configDirty) {
        if (own(this.config, name)) set[name] = this.config[name];
        else removed.push(name);
      }
      storage.setItem(key, JSON.stringify({ set, removed }));
    } catch {
      // Storage full or disabled: the changes still live in memory.
    }
  }

  private restoreUnsavedConfig(): void {
    const appId = this.app?.appId;
    if (!appId) return;
    try {
      const raw = this.localStorage()?.getItem(`${appId}-hakdoc-unsaved-config`);
      if (!raw) return;
      const saved = JSON.parse(raw) as { set?: Record<string, unknown>; removed?: string[] };
      for (const [name, value] of Object.entries(saved.set ?? {})) {
        this.config[name] = value;
        this.configDirty.add(name);
      }
      for (const name of saved.removed ?? []) {
        delete this.config[name];
        this.configDirty.add(name);
      }
    } catch {
      // Unreadable: nothing to restore.
    }
  }

  /** A change event for one of the two settings files that is not the echo of our own save reloads the store. */
  private noteConfigFileChange(path: string, mtime: number | undefined): void {
    for (const which of ['app', 'appearance'] as const) {
      if (path !== this.getConfigFile(which)) continue;
      if (mtime !== undefined && mtime === this.configMtime[which]) return;
      this.reloadConfigSoon();
    }
  }

  /**
   * After a reconnect the listing covers the visible tree only. Consumers of `raw` (plugin data,
   * core plugin settings, hotkeys, themes, snippets) compare modification times themselves, so
   * announcing the files of the config folder lets them catch up on what they missed.
   */
  private async announceConfigFolder(): Promise<void> {
    const list = async (folder: string): Promise<O.ListedFiles> => {
      try {
        return await this.adapter.list(folder);
      } catch {
        return { files: [], folders: [] };
      }
    };
    const top = await list(this.configDir);
    const paths = [...top.files];
    if (top.folders.includes(`${this.configDir}/plugins`)) {
      for (const each of (await list(`${this.configDir}/plugins`)).folders) paths.push(`${each}/data.json`);
    }
    if (top.folders.includes(`${this.configDir}/themes`)) {
      for (const each of (await list(`${this.configDir}/themes`)).folders) paths.push(`${each}/theme.css`);
    }
    if (top.folders.includes(`${this.configDir}/snippets`)) paths.push(...(await list(`${this.configDir}/snippets`)).files);
    for (const path of paths) {
      this.adapter.noteChange(path);
      this.trigger('raw', path);
    }
  }
}

