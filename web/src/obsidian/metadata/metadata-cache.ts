// The metadata cache: per-note `CachedMetadata`, the link graph and the indexing pipeline.
//
// Specs: design/compat/markdown.md §6 (shape, events and their order), vault-format.md §3 (link
// resolution, resolvedLinks / unresolvedLinks) and §4 (persistence), architecture.md "Decisions
// after the foundation stage" item 3 (the first pass ends before the layout loads).
//
// How it is put together:
// - The file index (`linkResolver`) follows the vault's `create` / `delete` / `rename` events
//   synchronously, from construction on, so link resolution is always current with the tree.
// - A note is indexed by a task: read the text, parse it off the main thread (parse-backend.ts),
//   store the result, fire `changed`, queue the note for link resolution. A task is keyed by path
//   and carries a generation number; a result that a later modify, rename or delete overtook is
//   dropped.
// - Link resolution is a queue of source paths drained in slices: `resolve` per note, `resolved`
//   when the queue is empty and no task is left.
// - The first pass is the same machinery: adopt what the persisted cache still has right, queue
//   every other note, wait, resolve everything once.
// Bulk work never runs longer than `SLICE_MS` without yielding to the main thread.
import type * as O from 'obsidian';
import { getAllTags } from '@shared/markdown/cache-helpers.ts';
import { parseFrontMatterAliases, parseFrontMatterTags } from '@shared/markdown/frontmatter.ts';
import { getLinkpath } from '@shared/markdown/links.ts';
import { LinkResolver, fileToLinktext, type LinkFormat } from '@shared/markdown/resolver.ts';
import { Events } from '../base/events';
import type * as I from '../internal';
import { CacheStore } from './cache-store';
import { expandMetadata, type CompactMetadata } from './compact';
import { InlineParseBackend, WorkerTimeoutError, createParseBackend, type ParseBackend } from './parse-backend';
import type { ParseResult } from './parse-note';
import { inferPropertyWidget, mergeInferredWidgets } from './property-inference';
import { Slicer, now, yieldToMain } from './scheduling';

/** Wait after a vault event before the note is re-read, so a burst of events costs one parse. */
const REINDEX_DEBOUNCE_MS = 10;
/** Batches being read and parsed at the same time. */
const MAX_ACTIVE_BATCHES = 2;
/** Upper bounds of one batch: keeps a response, a worker message and its result small. */
const MAX_BATCH_FILES = 64;
const MAX_BATCH_BYTES = 256 * 1024;
/** From this many notes on, one `read-many` round trip replaces per-file reads. */
const READ_MANY_MIN = 4;
/** A read that takes longer than this counts as failed. */
const READ_TIMEOUT_MS = 60_000;
/** Read attempts in a row before a note is put aside and retried later. */
const READ_ATTEMPTS = 3;
const RETRY_LATER_MS = 30_000;
const RETRY_LATER_MAX_MS = 10 * 60_000;
/** Minimum distance between two `index-progress` events. */
const PROGRESS_INTERVAL_MS = 100;

const hasOwn = Object.prototype.hasOwnProperty;

function own<T>(record: Record<string, T>, key: string): T | undefined {
  return hasOwn.call(record, key) ? record[key] : undefined;
}

// Paths are user data: plain assignment of a key such as `__proto__` would not create a property.
function setOwn<T>(record: Record<string, T>, key: string, value: T): void {
  if (key === '__proto__') Object.defineProperty(record, key, { value, enumerable: true, writable: true, configurable: true });
  else record[key] = value;
}

function lastSegment(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? path : path.slice(slash + 1);
}

function isMarkdownPath(path: string): boolean {
  return path.length > 3 && path.slice(-3).toLowerCase() === '.md';
}

// Files and folders are told apart by shape, not by class: the objects come from the vault, and
// this module must not depend on how the vault constructs them.
function isFolder(file: O.TAbstractFile): file is O.TFolder {
  return Array.isArray((file as O.TFolder).children);
}

function eachFile(folder: O.TFolder, visit: (file: O.TFile) => void): void {
  const stack: O.TAbstractFile[] = [...folder.children];
  while (stack.length > 0) {
    const item = stack.pop()!;
    if (isFolder(item)) stack.push(...item.children);
    else visit(item as O.TFile);
  }
}

interface Task {
  /** The file as the vault last reported it; replaced on rename. */
  file: O.TFile;
  /** Bumped by every event that makes an earlier read stale. */
  gen: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** Set when the file was deleted: whatever is in flight is dropped. */
  dead: boolean;
  /** Failed reads in a row. */
  attempts: number;
}

interface ReadResult {
  data: string;
  mtime: number;
  size: number;
}

interface LinkState {
  resolved: Record<string, number>;
  unresolved: Record<string, number>;
  names: string[];
}

/**
 * Result of `getBacklinksForFile`: `data` maps a source path to the references in that note which
 * point at the file. Copilot iterates `data` and takes its keys (plugin-surface §4.5).
 */
export class BacklinkIndex implements I.BacklinkResult {
  data: Map<string, O.Reference[]>;

  constructor() {
    this.data = new Map();
  }

  add(key: string, value: O.Reference): void {
    const list = this.data.get(key);
    if (list) list.push(value);
    else this.data.set(key, [value]);
  }

  get(key: string): O.Reference[] | null {
    return this.data.get(key) ?? null;
  }

  keys(): string[] {
    return Array.from(this.data.keys());
  }

  count(): number {
    let total = 0;
    for (const list of this.data.values()) total += list.length;
    return total;
  }
}

type UserIgnoreFilter = { regex: RegExp } | { prefix: string };

export class MetadataCache extends Events implements O.MetadataCache, I.MetadataCacheInternal, I.MetadataCacheBoot {
  app: I.AppInternal;
  vault: I.VaultInternal;

  /** Path → `{mtime, size, hash}` for every indexed file; a note appears once it has been parsed. */
  fileCache: Record<string, I.FileCacheEntry>;
  /** Content hash → metadata. Notes with identical content share one object. */
  metadataCache: Record<string, O.CachedMetadata>;
  resolvedLinks: Record<string, Record<string, number>>;
  unresolvedLinks: Record<string, Record<string, number>>;
  initialized: boolean;
  inProgressTaskCount: number;
  indexProgress: I.IndexProgress;

  /** The file index link resolution runs on: every file of the tree, attachments included. */
  linkResolver: LinkResolver;
  /** Compiled "Excluded files" entries and the config value they were compiled from. */
  userIgnoreFilters: UserIgnoreFilter[] | null;
  userIgnoreFiltersString: string;
  userIgnoreFilterCache: Record<string, boolean>;

  /** How notes are parsed. Assign before `initialize()` to override the worker (tests do). */
  parseBackend: ParseBackend | null;
  /**
   * Figures of the first pass, for tests and diagnosis: wall time, how many notes came from the
   * persisted cache, how many were parsed, the longest stretch of main-thread work between two
   * yields, and how often the pass yielded.
   */
  firstPassStats: { ms: number; cached: number; parsed: number; longestSliceMs: number; yields: number; backend: string } | null;

  private store: CacheStore | null;
  private started: boolean;
  private firstPass: Promise<void> | null;
  /** How many files use each content hash; a record nobody uses is dropped. */
  private hashRefs: Map<string, number>;
  private tasks: Map<string, Task>;
  private readQueue: Array<{ task: Task; gen: number }>;
  private activeBatches: number;
  private pumpScheduled: boolean;
  private idleWaiters: Array<() => void>;
  private resolveQueue: Set<string>;
  private draining: boolean;
  private drainScheduled: boolean;
  /** Something changed since the last `resolved`. */
  private unsettled: boolean;
  /** Lower-cased file name a link could resolve to → notes with such a link. */
  private sourcesByName: Map<string, Set<string>>;
  private namesBySource: Map<string, string[]>;
  /** Destination path → notes that link to it. */
  private backlinkSources: Map<string, Set<string>>;
  private cleanCallbacks: Array<() => void>;
  private tagCounts: Record<string, number> | null;
  private frontmatterTagCounts: Record<string, number> | null;
  private propertyScan: Map<string, { name: string; occurrences: number; widget: string | null }> | null;
  private lastProgressAt: number;
  private applySlicer: Slicer;

  constructor(app: O.App) {
    super();
    this.app = app as I.AppInternal;
    this.vault = this.app.vault;
    this.fileCache = {};
    this.metadataCache = {};
    this.resolvedLinks = {};
    this.unresolvedLinks = {};
    this.initialized = false;
    this.inProgressTaskCount = 0;
    this.indexProgress = { phase: 'idle', done: 0, total: 0, cached: 0 };
    this.linkResolver = new LinkResolver();
    this.userIgnoreFilters = null;
    this.userIgnoreFiltersString = '';
    this.userIgnoreFilterCache = {};
    this.parseBackend = null;
    this.firstPassStats = null;
    this.store = null;
    this.started = false;
    this.firstPass = null;
    this.hashRefs = new Map();
    this.tasks = new Map();
    this.readQueue = [];
    this.activeBatches = 0;
    this.pumpScheduled = false;
    this.idleWaiters = [];
    this.resolveQueue = new Set();
    this.draining = false;
    this.drainScheduled = false;
    this.unsettled = false;
    this.sourcesByName = new Map();
    this.namesBySource = new Map();
    this.backlinkSources = new Map();
    this.cleanCallbacks = [];
    this.tagCounts = null;
    this.frontmatterTagCounts = null;
    this.propertyScan = null;
    this.lastProgressAt = 0;
    this.applySlicer = new Slicer();

    // Registered here, before any plugin exists, so `deleted` reaches its listeners before the
    // vault `delete` listeners that plugins register later (markdown.md §6.5).
    this.vault.on('create', this.onVaultCreate, this);
    this.vault.on('modify', this.onVaultModify, this);
    this.vault.on('delete', this.onVaultDelete, this);
    this.vault.on('rename', this.onVaultRename, this);
  }

  // -------------------------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------------------------

  getFirstLinkpathDest(linkpath: string, sourcePath: string): O.TFile | null {
    const path = this.linkResolver.resolve(linkpath, sourcePath);
    return path === null ? null : this.fileAt(path);
  }

  getLinkpathDest(linkpath: string, sourcePath: string): O.TFile[] {
    const out: O.TFile[] = [];
    for (const path of this.linkResolver.candidates(linkpath, sourcePath)) {
      const file = this.fileAt(path);
      if (file) out.push(file);
    }
    return out;
  }

  getFileCache(file: O.TFile): O.CachedMetadata | null {
    return this.getCache(file.path);
  }

  getCache(path: string): O.CachedMetadata | null {
    const entry = own(this.fileCache, path);
    if (!entry) return null;
    // A file of another type has a record but nothing to say (vault-format.md §4).
    if (!isMarkdownPath(path)) return {};
    return own(this.metadataCache, entry.hash) ?? null;
  }

  getFileInfo(path: string): I.FileCacheEntry | undefined {
    return own(this.fileCache, path);
  }

  getCachedFiles(): string[] {
    return Object.keys(this.fileCache);
  }

  fileToLinktext(file: O.TFile, sourcePath: string, omitMdExtension: boolean = true): string {
    const format = this.vault.getConfig?.('newLinkFormat') as LinkFormat | undefined;
    return fileToLinktext(this.linkResolver, file.path, sourcePath, omitMdExtension, format ?? 'shortest');
  }

  getBacklinksForFile(file: O.TFile): BacklinkIndex {
    const out = new BacklinkIndex();
    const target = file.path;
    const sources = this.backlinkSources.get(target);
    if (!sources) return out;
    for (const source of sources) {
      const cache = this.getCache(source);
      if (!cache) continue;
      const collect = (ref: O.Reference): void => {
        if (this.linkResolver.resolve(getLinkpath(ref.link), source) === target) out.add(source, ref);
      };
      cache.links?.forEach(collect);
      cache.embeds?.forEach(collect);
      cache.frontmatterLinks?.forEach(collect);
    }
    return out;
  }

  /** Tag with `#` → number of occurrences over the vault, a nested tag counting for its parents too. */
  getTags(): Record<string, number> {
    return (this.tagCounts ??= this.countTags((cache) => getAllTags(cache)));
  }

  getFrontmatterTags(): Record<string, number> {
    return (this.frontmatterTagCounts ??= this.countTags((cache) => parseFrontMatterTags(cache.frontmatter)));
  }

  getLinkSuggestions(): I.LinkSuggestion[] {
    const out: I.LinkSuggestion[] = [];
    for (const file of this.vault.getFiles()) {
      out.push({ file, path: file.path });
      if (file.extension !== 'md') continue;
      const aliases = parseFrontMatterAliases(this.getCache(file.path)?.frontmatter);
      if (aliases) for (const alias of aliases) out.push({ file, path: file.path, alias });
    }
    const missing = new Set<string>();
    for (const source of Object.keys(this.unresolvedLinks)) {
      for (const linkpath of Object.keys(this.unresolvedLinks[source]!)) missing.add(linkpath);
    }
    for (const path of missing) out.push({ file: null, path });
    return out;
  }

  getFrontmatterPropertyValuesForKey(key: string): string[] {
    const wanted = key.toLowerCase();
    const values = new Set<string>();
    const add = (value: unknown): void => {
      if (typeof value === 'string' && value !== '') values.add(value);
    };
    this.eachFrontmatter((frontmatter) => {
      for (const name of Object.keys(frontmatter)) {
        if (name.toLowerCase() !== wanted) continue;
        const value = frontmatter[name];
        if (Array.isArray(value)) value.forEach(add);
        else add(value);
      }
    });
    return Array.from(values);
  }

  getAllPropertyInfos(): Record<string, I.VaultPropertyInfo> {
    // The scan over the vault is kept until a note changes; assignments are looked up each time,
    // because they change without the cache hearing of it.
    let seen = this.propertyScan;
    if (!seen) {
      seen = new Map();
      const scan = seen;
      this.eachFrontmatter((frontmatter) => {
        for (const name of Object.keys(frontmatter)) {
          const key = name.toLowerCase();
          const inferred = inferPropertyWidget(frontmatter[name]);
          const info = scan.get(key);
          if (info) {
            info.occurrences += 1;
            info.widget = mergeInferredWidgets(info.widget, inferred);
          } else {
            scan.set(key, { name, occurrences: 1, widget: inferred });
          }
        }
      });
      this.propertyScan = seen;
    }
    const types = this.app.metadataTypeManager as I.MetadataTypeManager | undefined;
    const out: Record<string, I.VaultPropertyInfo> = {};
    for (const [key, info] of seen) {
      const widget = types?.getAssignedWidget?.(info.name) ?? info.widget ?? 'text';
      setOwn(out, key, { name: info.name, widget, occurrences: info.occurrences });
    }
    return out;
  }

  /**
   * "Excluded files" test (vault-format.md §2.1): an entry written `/…/` is a case-insensitive
   * regular expression on the path, any other entry a case-insensitive path prefix.
   */
  isUserIgnored(path: string): boolean {
    const configured = this.vault.getConfig?.('userIgnoreFilters') as string[] | null | undefined;
    const signature = Array.isArray(configured) ? JSON.stringify(configured) : '';
    if (this.userIgnoreFilters === null || signature !== this.userIgnoreFiltersString) {
      this.userIgnoreFiltersString = signature;
      this.userIgnoreFilterCache = {};
      this.userIgnoreFilters = [];
      for (const raw of Array.isArray(configured) ? configured : []) {
        if (typeof raw !== 'string') continue;
        const entry = raw.trim();
        if (entry === '') continue;
        if (entry.length > 2 && entry.startsWith('/') && entry.endsWith('/')) {
          try {
            this.userIgnoreFilters.push({ regex: new RegExp(entry.slice(1, -1), 'i') });
          } catch {
            // An entry that is not a valid expression matches nothing.
          }
        } else {
          this.userIgnoreFilters.push({ prefix: entry.toLowerCase() });
        }
      }
    }
    if (this.userIgnoreFilters.length === 0) return false;
    const known = own(this.userIgnoreFilterCache, path);
    if (known !== undefined) return known;
    const lower = path.toLowerCase();
    const ignored = this.userIgnoreFilters.some((filter) => ('regex' in filter ? filter.regex.test(path) : lower.startsWith(filter.prefix)));
    setOwn(this.userIgnoreFilterCache, path, ignored);
    return ignored;
  }

  /** Writes what is queued for the persisted cache now instead of after the usual delay. */
  flushPersisted(): Promise<void> {
    return this.store ? this.store.flush() : Promise.resolve();
  }

  isCacheClean(): boolean {
    return this.isQuiet() && !this.unsettled;
  }

  /** Nothing to parse and nothing to resolve; a `resolved` may still be owed. */
  private isQuiet(): boolean {
    return this.initialized && this.tasks.size === 0 && this.resolveQueue.size === 0 && !this.draining;
  }

  onCleanCache(callback: () => void): void {
    if (this.isCacheClean()) callback();
    else this.cleanCallbacks.push(callback);
  }

  // -------------------------------------------------------------------------------------------
  // First pass
  // -------------------------------------------------------------------------------------------

  /** Resolves when the first full pass has ended (see `MetadataCacheBoot`). Never rejects. */
  initialize(): Promise<void> {
    return (this.firstPass ??= this.runFirstPass());
  }

  private async runFirstPass(): Promise<void> {
    const startedAt = now();
    const slicer = new Slicer();
    this.applySlicer = slicer;
    this.started = true;
    let cached = 0;
    let total = 0;
    try {
      // The tree as it stands. Normally every path is known already from the `create` events of
      // `vault.populate`; this makes the cache correct for a vault that was filled before it existed.
      const files = this.vault.getFiles();
      for (const file of files) {
        this.linkResolver.add(file.path);
        if (file.extension === 'md') total += 1;
      }
      this.setProgress({ phase: 'cache', done: 0, total, cached: 0 }, true);

      slicer.stop();
      this.store = await CacheStore.open(`${this.app.appId}-cache`);
      const persisted = this.store ? await this.store.load(slicer) : { files: new Map<string, I.FileCacheEntry>(), metadata: new Map<string, CompactMetadata>() };
      slicer.restart();

      const stale: O.TFile[] = [];
      for (const file of files) {
        const path = file.path;
        // Deleted since the snapshot: its record, if any, is swept below.
        if (!this.linkResolver.has(path)) continue;
        // Already indexed by a vault event that arrived meanwhile: its record is the fresh one.
        if (own(this.fileCache, path)) {
          persisted.files.delete(path);
          continue;
        }
        if (file.extension !== 'md') {
          setOwn(this.fileCache, path, { mtime: file.stat.mtime, size: file.stat.size, hash: '' });
        } else {
          const record = persisted.files.get(path);
          const compact =
            record && record.hash && record.mtime === file.stat.mtime && record.size === file.stat.size
              ? persisted.metadata.get(record.hash)
              : undefined;
          if (record && compact) {
            if (!own(this.metadataCache, record.hash)) setOwn(this.metadataCache, record.hash, expandMetadata(compact));
            this.retain(record.hash);
            setOwn(this.fileCache, path, { mtime: record.mtime, size: record.size, hash: record.hash });
            cached += 1;
          } else {
            stale.push(file);
          }
        }
        persisted.files.delete(path);
        if (slicer.due()) {
          this.setProgress({ done: cached, cached });
          await slicer.yield();
        }
      }
      // Records of files that are gone.
      if (this.store) for (const path of persisted.files.keys()) this.store.deleteFile(path);

      this.setProgress({ phase: 'index', done: cached, cached }, true);
      for (const file of stale) {
        if (this.linkResolver.has(file.path)) this.enqueue(file, 0);
        if (slicer.due()) await slicer.yield();
      }
      slicer.stop();
      await this.whenIndexed();
      slicer.restart();

      // Metadata records no file refers to any more.
      if (this.store) for (const hash of persisted.metadata.keys()) if (!this.hashRefs.has(hash)) this.store.deleteMetadata(hash);
    } catch (error) {
      // The layout waits for this promise: whatever went wrong, finish with what there is.
      console.error('[metadata] the first indexing pass failed part-way', error);
    }

    try {
      this.setProgress({ phase: 'links' }, true);
      for (const path of this.linkResolver.all()) {
        if (isMarkdownPath(path)) this.resolveQueue.add(path);
      }
      slicer.restart();
      await this.drainQueue(slicer);
    } catch (error) {
      console.error('[metadata] resolving links failed', error);
    }
    slicer.stop();
    this.applySlicer = new Slicer();

    const backend = this.parseBackend;
    const inline = backend instanceof InlineParseBackend ? backend : null;
    this.firstPassStats = {
      ms: now() - startedAt,
      cached,
      parsed: Math.max(0, this.indexProgress.done - cached),
      longestSliceMs: Math.max(slicer.longest, inline?.longestSlice ?? 0),
      yields: slicer.yields + (inline?.yields ?? 0),
      backend: backend?.kind ?? 'none',
    };
    // One worker is enough from here on.
    backend?.shrink(1);

    // A phone may suspend or discard a hidden page at any moment: do not sit on unwritten records.
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') void this.flushPersisted();
      });
    }

    this.initialized = true;
    this.unsettled = false;
    this.setProgress({ phase: 'done' }, true);
    this.trigger('resolved');
    this.trigger('finished');
    this.runCleanCallbacks();
    // Events that arrived during the last steps.
    this.requestDrain();
  }

  private setProgress(patch: Partial<I.IndexProgress>, force: boolean = false): void {
    Object.assign(this.indexProgress, patch);
    // Notes created while the pass runs are counted too.
    if (this.indexProgress.done > this.indexProgress.total) this.indexProgress.total = this.indexProgress.done;
    const time = now();
    if (!force && time - this.lastProgressAt < PROGRESS_INTERVAL_MS) return;
    this.lastProgressAt = time;
    this.trigger('index-progress', this.indexProgress);
  }

  // -------------------------------------------------------------------------------------------
  // Vault events
  // -------------------------------------------------------------------------------------------

  private onVaultCreate(file: O.TAbstractFile): void {
    if (isFolder(file)) return;
    this.addFile(file as O.TFile);
  }

  private addFile(file: O.TFile): void {
    const path = file.path;
    this.linkResolver.add(path);
    if (!this.started) return;
    if (file.extension === 'md') {
      this.enqueue(file);
    } else {
      setOwn(this.fileCache, path, { mtime: file.stat.mtime, size: file.stat.size, hash: '' });
    }
    // Links in other notes may resolve to the new file, or resolve differently because of it.
    this.queueSourcesOf(path);
    this.changedTree();
  }

  private onVaultModify(file: O.TAbstractFile): void {
    if (isFolder(file) || !this.started) return;
    const path = file.path;
    if (!this.linkResolver.has(path)) {
      this.addFile(file as O.TFile);
    } else if ((file as O.TFile).extension === 'md') {
      this.enqueue(file as O.TFile);
    } else {
      setOwn(this.fileCache, path, { mtime: (file as O.TFile).stat.mtime, size: (file as O.TFile).stat.size, hash: '' });
    }
  }

  private onVaultDelete(file: O.TAbstractFile): void {
    if (isFolder(file)) {
      // Normally the vault reports every file of a deleted folder itself; whatever it did not is
      // removed here, and a later event for the same file finds nothing left to do.
      eachFile(file, (child) => this.removeFile(child));
      return;
    }
    this.removeFile(file as O.TFile);
  }

  private removeFile(file: O.TFile): void {
    const path = file.path;
    if (!this.linkResolver.has(path)) return;
    const entry = own(this.fileCache, path);
    // The previous cache is still readable through `getFileCache` while `deleted` runs.
    if (this.started && isMarkdownPath(path)) this.trigger('deleted', file, this.getCache(path));
    this.linkResolver.remove(path);
    const task = this.tasks.get(path);
    if (task) {
      task.dead = true;
      this.dropTask(path, task);
    }
    if (entry) {
      delete this.fileCache[path];
      if (entry.hash) {
        this.release(entry.hash);
        this.store?.deleteFile(path);
      }
    }
    this.clearLinks(path);
    this.resolveQueue.delete(path);
    this.invalidateDerived();
    if (!this.started) return;
    this.queueSourcesOf(path);
    this.changedTree();
  }

  private onVaultRename(file: O.TAbstractFile, oldPath: string): void {
    if (isFolder(file)) {
      // As for delete: handle the files the vault did not report one by one.
      const newPrefix = file.path + '/';
      const oldPrefix = oldPath + '/';
      eachFile(file, (child) => {
        if (child.path.startsWith(newPrefix)) this.moveFile(child, oldPrefix + child.path.slice(newPrefix.length));
      });
      return;
    }
    this.moveFile(file as O.TFile, oldPath);
  }

  private moveFile(file: O.TFile, oldPath: string): void {
    const newPath = file.path;
    if (oldPath === newPath) return;
    if (!this.linkResolver.has(oldPath)) {
      // Already moved (the folder event came first), or never seen at all.
      if (!this.linkResolver.has(newPath)) this.addFile(file);
      return;
    }
    this.linkResolver.rename(oldPath, newPath);
    if (!this.started) return;

    const wasMarkdown = isMarkdownPath(oldPath);
    const isMarkdown = file.extension === 'md';

    // The entry moves at once, without a `changed` (markdown.md §6.5).
    let entry = own(this.fileCache, oldPath);
    if (entry) {
      delete this.fileCache[oldPath];
      if (entry.hash) this.store?.deleteFile(oldPath);
      if (!isMarkdown && entry.hash) {
        this.release(entry.hash);
        entry = { mtime: entry.mtime, size: entry.size, hash: '' };
      }
      if (isMarkdown && !entry.hash) {
        entry = undefined;
      } else {
        setOwn(this.fileCache, newPath, entry);
        if (entry.hash) this.store?.putFile(newPath, entry);
      }
    }
    const links = this.clearLinks(oldPath);
    if (links && isMarkdown) this.setLinks(newPath, links);
    if (!isMarkdown && !entry) setOwn(this.fileCache, newPath, { mtime: file.stat.mtime, size: file.stat.size, hash: '' });

    const task = this.tasks.get(oldPath);
    if (task) {
      this.tasks.delete(oldPath);
      if (isMarkdown) {
        task.file = file;
        this.tasks.set(newPath, task);
        // A read that is under way asked for the old path: start over under the new one.
        this.enqueue(file);
      } else {
        task.dead = true;
        this.dropTask(oldPath, task);
      }
    }
    // A note that has no metadata under its new name yet: it was never indexed, or became Markdown.
    if (isMarkdown && !entry && !this.tasks.has(newPath)) this.enqueue(file);

    if (this.resolveQueue.delete(oldPath) || (isMarkdown && wasMarkdown)) this.resolveQueue.add(newPath);
    // Every note that linked to the old or the new name, and the note itself: where it sits
    // decides how its own links resolve.
    this.queueSourcesOf(oldPath);
    this.queueSourcesOf(newPath);
    this.invalidateDerived();
    this.changedTree();
  }

  private changedTree(): void {
    this.unsettled = true;
    this.requestDrain();
  }

  // -------------------------------------------------------------------------------------------
  // Indexing tasks
  // -------------------------------------------------------------------------------------------

  /** Queues a note to be (re-)indexed after `delay` ms; a task already waiting is restarted. */
  private enqueue(file: O.TFile, delay: number = REINDEX_DEBOUNCE_MS): void {
    const path = file.path;
    let task = this.tasks.get(path);
    if (!task) {
      task = { file, gen: 0, timer: null, dead: false, attempts: 0 };
      this.tasks.set(path, task);
      this.inProgressTaskCount = this.tasks.size;
    }
    task.file = file;
    task.gen += 1;
    this.unsettled = true;
    if (task.timer !== null) clearTimeout(task.timer);
    task.timer = null;
    const current = task;
    const gen = task.gen;
    const ready = (): void => {
      current.timer = null;
      if (current.dead || current.gen !== gen) return;
      this.readQueue.push({ task: current, gen });
      this.schedulePump();
    };
    if (delay <= 0) ready();
    else task.timer = setTimeout(ready, delay);
  }

  private dropTask(path: string, task: Task): void {
    if (task.timer !== null) clearTimeout(task.timer);
    task.timer = null;
    if (this.tasks.get(path) === task) this.tasks.delete(path);
    this.inProgressTaskCount = this.tasks.size;
    if (this.tasks.size === 0) {
      for (const wake of this.idleWaiters.splice(0)) wake();
      this.requestDrain();
    }
  }

  /** The task is over for the generation that just completed. */
  private finishTask(task: Task): void {
    this.dropTask(task.file.path, task);
  }

  private whenIndexed(): Promise<void> {
    if (this.tasks.size === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  /** Starts batches after the current synchronous run, so notes queued together are read together. */
  private schedulePump(): void {
    if (this.pumpScheduled) return;
    this.pumpScheduled = true;
    queueMicrotask(() => {
      this.pumpScheduled = false;
      this.pump();
    });
  }

  private pump(): void {
    while (this.activeBatches < MAX_ACTIVE_BATCHES && this.readQueue.length > 0) {
      const batch: Array<{ task: Task; gen: number }> = [];
      let bytes = 0;
      while (this.readQueue.length > 0 && batch.length < MAX_BATCH_FILES) {
        const next = this.readQueue[0]!;
        const size = next.task.file.stat?.size ?? 0;
        if (batch.length > 0 && bytes + size > MAX_BATCH_BYTES) break;
        this.readQueue.shift();
        if (next.task.dead || next.task.gen !== next.gen) continue;
        batch.push(next);
        bytes += size;
      }
      if (batch.length === 0) continue;
      this.activeBatches += 1;
      void this.runBatch(batch)
        .catch((error) => {
          console.error('[metadata] indexing a batch failed', error);
          for (const { task, gen } of batch) if (!task.dead && task.gen === gen) this.finishTask(task);
        })
        .then(() => {
          this.activeBatches -= 1;
          this.pump();
        });
    }
  }

  private async runBatch(batch: Array<{ task: Task; gen: number }>): Promise<void> {
    const read = await this.readBatch(batch.map((item) => item.task));
    const live: Array<{ task: Task; gen: number; read: ReadResult }> = [];
    batch.forEach((item, index) => {
      const { task, gen } = item;
      if (task.dead || task.gen !== gen) return;
      const result = read[index];
      if (result === null || result === undefined) {
        // Gone on the server: the delete event is on its way, or has been handled.
        this.finishTask(task);
      } else if (result instanceof Error) {
        this.readFailed(task, gen, result);
      } else {
        task.attempts = 0;
        live.push({ task, gen, read: result });
      }
    });
    if (live.length === 0) return;

    const parsed = await this.parse(live.map((item) => item.read.data));
    const slicer = this.applySlicer;
    slicer.restart();
    for (let i = 0; i < live.length; i++) {
      const { task, gen, read: content } = live[i]!;
      if (task.dead || task.gen !== gen) continue;
      const result = parsed[i];
      this.finishTask(task);
      if (!result || 'error' in result) {
        console.warn(`[metadata] could not parse ${task.file.path}: ${result ? result.error : 'no result'}`);
        continue;
      }
      this.applyParsed(task.file, content, result.hash, result.meta);
      if (slicer.due()) await slicer.yield();
    }
    slicer.stop();
  }

  private readFailed(task: Task, gen: number, error: Error): void {
    task.attempts += 1;
    const file = task.file;
    if (task.attempts < READ_ATTEMPTS) {
      // Same generation, a little later.
      task.timer = setTimeout(() => {
        task.timer = null;
        if (task.dead || task.gen !== gen) return;
        this.readQueue.push({ task, gen });
        this.schedulePump();
      }, 300 * task.attempts * task.attempts);
      return;
    }
    // Put aside so the cache can settle (the first pass must end), and tried again later.
    const round = Math.floor(task.attempts / READ_ATTEMPTS);
    const wait = Math.min(RETRY_LATER_MAX_MS, RETRY_LATER_MS * 2 ** (round - 1));
    console.warn(`[metadata] could not read ${file.path}; trying again in ${Math.round(wait / 1000)} s`, error);
    const attempts = task.attempts;
    this.finishTask(task);
    setTimeout(() => {
      const path = file.path;
      if (!this.linkResolver.has(path) || this.tasks.has(path) || own(this.fileCache, path)) return;
      this.enqueue(file, 0);
      const retry = this.tasks.get(path);
      if (retry) retry.attempts = attempts;
    }, wait);
  }

  /** Texts of a batch, in order: a result, `null` for a file that no longer exists, or the error. */
  private async readBatch(tasks: Task[]): Promise<Array<ReadResult | null | Error>> {
    const readMany = this.app.api?.readMany;
    let many: Record<string, ReadResult | null> | null = null;
    if (tasks.length >= READ_MANY_MIN && typeof readMany === 'function') {
      try {
        many = await withTimeout(
          readMany.call(
            this.app.api,
            tasks.map((task) => task.file.path),
          ),
          READ_TIMEOUT_MS,
        );
      } catch {
        // One by one instead, so one bad path does not cost the whole batch.
      }
    }
    return Promise.all(
      tasks.map(async (task): Promise<ReadResult | null | Error> => {
        const file = task.file;
        const batched = many ? own(many, file.path) : undefined;
        if (batched) {
          // The batch route hands the file's text over as it is on disk; the single-file route
          // decodes it the way `TextDecoder` does, without a byte-order mark. Positions must refer
          // to the text `vault.cachedRead` returns, so both are made the same here.
          const data = batched.data.charCodeAt(0) === 0xfeff ? batched.data.slice(1) : batched.data;
          return { data, mtime: batched.mtime, size: batched.size };
        }
        // Not in the batch answer: the route also leaves out what it would not read (not a file,
        // over its size budget). The single read tells a missing file from the rest.
        try {
          const data = await withTimeout(this.vault.cachedRead(file), READ_TIMEOUT_MS);
          return { data, mtime: file.stat.mtime, size: file.stat.size };
        } catch (error) {
          if ((error as { code?: string } | null)?.code === 'ENOENT') return null;
          return error instanceof Error ? error : new Error(String(error));
        }
      }),
    );
  }

  private async parse(texts: string[]): Promise<ParseResult[]> {
    for (;;) {
      const backend = (this.parseBackend ??= createParseBackend());
      try {
        return await backend.parse(texts);
      } catch (error) {
        if (error instanceof WorkerTimeoutError) {
          // One note is taking unreasonably long. Alone, it is given up on; in company, the
          // batch is retried note by note so the others are not lost with it.
          if (texts.length === 1) return [{ error: 'parsing timed out' }];
          const out: ParseResult[] = [];
          for (const text of texts) out.push((await this.parse([text]))[0]!);
          return out;
        }
        if (backend.kind === 'inline') return texts.map(() => ({ error: String(error) }));
        // The worker could not be started or died: parse in the page from now on.
        if (this.parseBackend === backend) {
          console.warn('[metadata] index worker unavailable; parsing in the page instead', error);
          backend.dispose();
          this.parseBackend = new InlineParseBackend();
        }
      }
    }
  }

  private applyParsed(file: O.TFile, read: ReadResult, hash: string, compact: CompactMetadata): void {
    const path = file.path;
    if (!this.linkResolver.has(path)) return;
    const previous = own(this.fileCache, path);
    let cache = own(this.metadataCache, hash);
    if (!cache) {
      cache = expandMetadata(compact);
      setOwn(this.metadataCache, hash, cache);
      this.store?.putMetadata(hash, compact);
    }
    this.retain(hash);
    if (previous?.hash) this.release(previous.hash);
    const entry: I.FileCacheEntry = { mtime: read.mtime, size: read.size, hash };
    setOwn(this.fileCache, path, entry);
    this.store?.putFile(path, entry);
    this.invalidateDerived();
    if (!this.initialized && !previous?.hash) this.setProgress({ done: this.indexProgress.done + 1 });

    this.trigger('changed', file, read.data, cache);
    this.resolveQueue.add(path);
    this.unsettled = true;
    this.requestDrain();
  }

  private retain(hash: string): void {
    this.hashRefs.set(hash, (this.hashRefs.get(hash) ?? 0) + 1);
  }

  private release(hash: string): void {
    const left = (this.hashRefs.get(hash) ?? 0) - 1;
    if (left > 0) {
      this.hashRefs.set(hash, left);
      return;
    }
    this.hashRefs.delete(hash);
    delete this.metadataCache[hash];
    this.store?.deleteMetadata(hash);
  }

  // -------------------------------------------------------------------------------------------
  // Link graph
  // -------------------------------------------------------------------------------------------

  /**
   * A note's links, counted per destination (vault-format.md §3.8), and the lower-cased file names
   * those links could resolve to (§3.2 step 2), which is what decides whose links are looked at
   * again when a file appears, moves or goes.
   *
   * Same result as `resolveNoteLinks` of shared/markdown, which is what the tests compare against;
   * counted here because that function adds onto inherited members for a link target named like
   * one (`[[constructor]]`, `[[toString]]`), and because the names come out of the same walk.
   */
  private computeLinks(cache: O.CachedMetadata, sourcePath: string): LinkState {
    const resolved: Record<string, number> = {};
    const unresolved: Record<string, number> = {};
    const names = new Set<string>();
    const count = (ref: O.Reference): void => {
      const linkpath = getLinkpath(ref.link);
      const destination = this.linkResolver.resolve(linkpath, sourcePath);
      if (destination !== null) {
        setOwn(resolved, destination, (own(resolved, destination) ?? 0) + 1);
      } else {
        const key = isMarkdownPath(linkpath) ? linkpath.slice(0, -3) : linkpath;
        setOwn(unresolved, key, (own(unresolved, key) ?? 0) + 1);
      }
      if (linkpath === '') return;
      const name = lastSegment(linkpath).toLowerCase();
      if (name.includes('.')) names.add(name);
      names.add(name + '.md');
    };
    cache.links?.forEach(count);
    cache.embeds?.forEach(count);
    cache.frontmatterLinks?.forEach(count);
    return { resolved, unresolved, names: Array.from(names) };
  }

  /** Queues every note with a link that the file at `path` could be, or could have been, the target of. */
  private queueSourcesOf(path: string): void {
    const sources = this.sourcesByName.get(lastSegment(path).toLowerCase());
    if (!sources) return;
    for (const source of sources) this.resolveQueue.add(source);
  }

  private resolveFile(path: string): void {
    const cache = isMarkdownPath(path) ? this.getCache(path) : null;
    // Not parsed yet: its own task queues it again.
    if (!cache) return;
    this.setLinks(path, this.computeLinks(cache, path));
    const file = this.fileAt(path);
    if (file) this.trigger('resolve', file);
  }

  private setLinks(path: string, links: LinkState): void {
    const previous = own(this.resolvedLinks, path);
    if (previous) {
      for (const destination of Object.keys(previous)) {
        if (!hasOwn.call(links.resolved, destination)) this.removeFrom(this.backlinkSources, destination, path);
      }
    }
    for (const destination of Object.keys(links.resolved)) this.addTo(this.backlinkSources, destination, path);
    const names = this.namesBySource.get(path);
    if (names) for (const name of names) this.removeFrom(this.sourcesByName, name, path);
    for (const name of links.names) this.addTo(this.sourcesByName, name, path);
    this.namesBySource.set(path, links.names);
    setOwn(this.resolvedLinks, path, links.resolved);
    setOwn(this.unresolvedLinks, path, links.unresolved);
  }

  private clearLinks(path: string): LinkState | null {
    const resolved = own(this.resolvedLinks, path);
    const unresolved = own(this.unresolvedLinks, path);
    const names = this.namesBySource.get(path);
    if (resolved) for (const destination of Object.keys(resolved)) this.removeFrom(this.backlinkSources, destination, path);
    if (names) for (const name of names) this.removeFrom(this.sourcesByName, name, path);
    this.namesBySource.delete(path);
    delete this.resolvedLinks[path];
    delete this.unresolvedLinks[path];
    return resolved && unresolved ? { resolved, unresolved, names: names ?? [] } : null;
  }

  private addTo(index: Map<string, Set<string>>, key: string, value: string): void {
    const set = index.get(key);
    if (set) set.add(value);
    else index.set(key, new Set([value]));
  }

  private removeFrom(index: Map<string, Set<string>>, key: string, value: string): void {
    const set = index.get(key);
    if (!set) return;
    set.delete(value);
    if (set.size === 0) index.delete(key);
  }

  private requestDrain(): void {
    // Nothing is resolved before the first pass has parsed everything: it resolves every note once.
    if (!this.initialized || this.drainScheduled) return;
    this.drainScheduled = true;
    void yieldToMain().then(() => {
      this.drainScheduled = false;
      void this.drainQueue(new Slicer()).then(() => this.settle());
    });
  }

  private async drainQueue(slicer: Slicer): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.resolveQueue.size > 0) {
        const path = this.resolveQueue.values().next().value as string;
        this.resolveQueue.delete(path);
        this.resolveFile(path);
        if (slicer.due()) {
          if (!this.initialized) this.setProgress({});
          await slicer.yield();
        }
      }
    } finally {
      this.draining = false;
      slicer.stop();
    }
  }

  /** `resolved` once the queue is empty and nothing is left to parse, then the clean-cache callbacks. */
  private settle(): void {
    if (!this.isQuiet()) {
      if (this.resolveQueue.size > 0) this.requestDrain();
      return;
    }
    if (this.unsettled) {
      this.unsettled = false;
      this.trigger('resolved');
    }
    // A listener may have changed something.
    if (this.isCacheClean()) this.runCleanCallbacks();
  }

  private runCleanCallbacks(): void {
    for (const callback of this.cleanCallbacks.splice(0)) {
      try {
        callback();
      } catch (error) {
        setTimeout(() => {
          throw error;
        }, 0);
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Derived views
  // -------------------------------------------------------------------------------------------

  private invalidateDerived(): void {
    this.tagCounts = null;
    this.frontmatterTagCounts = null;
    this.propertyScan = null;
  }

  private fileAt(path: string): O.TFile | null {
    const file = this.vault.getAbstractFileByPath(path);
    return file && !isFolder(file) ? (file as O.TFile) : null;
  }

  private eachFrontmatter(visit: (frontmatter: Record<string, unknown>) => void): void {
    for (const path of Object.keys(this.fileCache)) {
      const frontmatter = this.getCache(path)?.frontmatter;
      if (frontmatter) visit(frontmatter);
    }
  }

  private countTags(tagsOf: (cache: O.CachedMetadata) => string[] | null): Record<string, number> {
    // Tags differ in case only by spelling: the first spelling seen names the entry.
    const counts = new Map<string, { name: string; count: number }>();
    const add = (tag: string): void => {
      const key = tag.toLowerCase();
      const entry = counts.get(key);
      if (entry) entry.count += 1;
      else counts.set(key, { name: tag, count: 1 });
    };
    for (const path of Object.keys(this.fileCache)) {
      const cache = this.getCache(path);
      const tags = cache ? tagsOf(cache) : null;
      if (!tags) continue;
      for (const tag of tags) {
        add(tag);
        // `#a/b/c` also counts for `#a/b` and `#a`.
        for (let slash = tag.lastIndexOf('/'); slash > 1; slash = tag.lastIndexOf('/', slash - 1)) add(tag.slice(0, slash));
      }
    }
    const out: Record<string, number> = {};
    for (const { name, count } of counts.values()) setOwn(out, name, count);
    return out;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
