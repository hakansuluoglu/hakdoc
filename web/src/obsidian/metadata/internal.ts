// Seams owned by metadata/: undocumented members of the metadata cache and the property type manager.
// Types only. Spec references: PL = design/compat/plugin-loader.md, VF = vault-format.md,
// MD = markdown.md, PS = plugin-surface.md, ARCH = design/architecture.md.
import type * as O from 'obsidian';
import type { AppInternal, EventsOn } from '../internal';

// ---------------------------------------------------------------------------------------------
// Metadata cache
// ---------------------------------------------------------------------------------------------

/** Metadata-cache events with their argument lists; all four are public [MD §6.5]. */
export interface MetadataCacheEventMap {
  /** After a Markdown file was created or modified and re-indexed; never for other extensions [MD §6.5]. */
  changed: [file: O.TFile, data: string, cache: O.CachedMetadata];
  /** Fired before vault `delete` listeners registered after start-up run; the old cache is still readable [MD §6.5]. */
  deleted: [file: O.TFile, prevCache: O.CachedMetadata | null];
  /** After that file's entries in `resolvedLinks` / `unresolvedLinks` were recomputed [MD §6.5]. */
  resolve: [file: O.TFile];
  /** Whenever the link-resolution queue drains; the first one marks the end of the initial index [MD §6.5]. */
  resolved: [];
  /** Internal end-of-initialisation marker, observed by name only [MD §6.5]. */
  finished: [];
}

/** One record of the `file` store: what the cache knows about a path [VF §4]. */
export interface FileCacheEntry {
  /** The server's modification time, so all clients agree [VF §4]. */
  mtime: number;
  /** Size in bytes; with `mtime` it decides whether the entry is reused [VF §4]. */
  size: number;
  /** Lower-case hex SHA-256 of the content; key of the shared metadata record [VF §4]. */
  hash: string;
}

/** Result of `getBacklinksForFile`; Copilot iterates `data` as `[sourcePath, …]` entries and also takes its keys [PS §4.5]. */
export interface BacklinkResult {
  /** Source path → the references in that file which point at the target. Only the key side is observed [PS §4.5]. */
  data: Map<string, O.ReferenceCache[]>;
}

/** `app.metadataCache` beyond the public typings. */
export interface MetadataCacheInternal extends O.MetadataCache {
  /** Public `on` plus arbitrary plugin-defined names (`dataview:index-ready`, `dataview:api-ready`, …) [PS §4.6]. LOAD PATH (Dataview triggers its own names). */
  on: O.MetadataCache['on'] & EventsOn<MetadataCacheEventMap>;

  /** Ranked candidates behind `getFirstLinkpathDest` [MD §6.3]. */
  getLinkpathDest(linkpath: string, sourcePath: string): O.TFile[];
  /** Copilot: files linking to `file` [PS §4.5]. */
  getBacklinksForFile(file: O.TFile): BacklinkResult;
  /** "Excluded files" test against `userIgnoreFilters`; Copilot [VF §2.1, PS §4.5]. */
  isUserIgnored(path: string): boolean;
  /** The `file` store record for a path, or `undefined` [VF §4]. */
  getFileInfo(path: string): FileCacheEntry | undefined;
  /** Path → record for every file in the tree; observed as a name probe in Tasks [PS §4.5]. */
  fileCache: Record<string, FileCacheEntry>;
  /** Tag (with `#`) → count over the vault; observed as a name probe in Copilot, shape not verified [PS §4.5]. */
  getTags(): Record<string, number>;
}

/** Boot-phase calls `App` makes on the metadata cache. */
export interface MetadataCacheBoot {
  /**
   * Phase 7, after `vault.populate`. Opens the IndexedDB cache, adopts every entry whose mtime and
   * size still match, and starts indexing the rest in the background; resolves once cached entries
   * are readable through `getFileCache`. `changed`/`resolve` follow per file and the first `resolved`
   * fires when the first full pass ends, which may be after layout-ready [ARCH start-up 7-8, PL §4.1 step 9].
   */
  initialize(): Promise<void>;
}

/** `new MetadataCache(app)`. May read `app.vault`, `app.api` and `app.appId`; subscribes to vault events here. */
export type MetadataCacheConstructor = new (app: AppInternal) => MetadataCacheInternal & MetadataCacheBoot;

// ---------------------------------------------------------------------------------------------
// Property types
// ---------------------------------------------------------------------------------------------

/** Widget ids: user-assignable ones plus the three internal ones [PL §6.8, VF §1.8]. */
export type PropertyWidgetType =
  | 'aliases'
  | 'checkbox'
  | 'date'
  | 'datetime'
  | 'multitext'
  | 'number'
  | 'tags'
  | 'text'
  | 'file'
  | 'folder'
  | 'property';

/** Entry of `metadataTypeManager.properties`. Tasks compares an (absent) `type` field against its own type and then calls `setType` [PL §6.8, PS §3.5]. */
export interface PropertyInfo {
  /** Property key as written [PL §6.8]. */
  name: string;
  /** Widget id shown for it [PL §6.8]. */
  widget: string;
  /** Not present in 1.15.1; tolerated because Tasks reads it [PL §6.8]. */
  type?: string;
}

/** Entry of `registeredTypeWidgets` [PL §6.8]. */
export interface PropertyTypeWidget {
  /** Widget id [PL §6.8]. */
  type: string;
  /** Icon id [PL §6.8]. */
  icon: string;
  /** Display name [PL §6.8]. */
  name(): string;
  /** Whether a value fits this widget [PL §6.8]. */
  validate(value: unknown): boolean;
  /** Renders an editor for one value; the context argument is observed by arity only [PL §6.8]. */
  render(containerEl: HTMLElement, value: unknown, ctx: unknown): unknown;
  /** Present on some widgets only [PL §6.8]. */
  reservedKeys?: string[];
}

/** `app.metadataTypeManager` [PL §6.8]. LOAD PATH (Tasks calls `getAllProperties` and `setType` during start-up, inside a try/catch). */
export interface MetadataTypeManager extends O.Events {
  /** Single event `changed`; the argument is not observed [PL §6.8]. */
  on: EventsOn<{ changed: [name?: string] }>;
  /** Back-reference [PL §6.8]. */
  app: AppInternal;
  /** Property key → info, for every property seen in the vault or assigned [PL §6.8]. */
  properties: Record<string, PropertyInfo>;
  /** User-assigned types; exact shape not observed (key → widget id is what `types.json` holds) [PL §6.8]. */
  assignedWidgets: Record<string, string>;
  /** Widget id → widget [PL §6.8]. */
  registeredTypeWidgets: Record<string, PropertyTypeWidget>;

  /** Returns `properties`; Tasks reads `[name]?.type` on the result [PL §6.8, PS §3.5]. LOAD PATH (Tasks, inside a try/catch). */
  getAllProperties(): Record<string, PropertyInfo>;
  /** Info for one key [PL §6.8]. */
  getPropertyInfo(name: string): PropertyInfo | undefined;
  /** User-assigned widget id for a key, if any [PL §6.8]. */
  getAssignedWidget(name: string): string | null | undefined;
  /** Observed by name and arity only [PL §6.8]. */
  getWidget(type: string): PropertyTypeWidget | undefined;
  /** `{expected, inferred}` widgets for a property and a sample value [PL §6.8]. */
  getTypeInfo(name: string, value: unknown): { expected: PropertyTypeWidget; inferred: PropertyTypeWidget };
  /** Assigns a widget id, saves `types.json`, fires `changed` [PL §6.8]. LOAD PATH (Tasks, inside a try/catch). */
  setType(name: string, type: string): void | Promise<void>;
  /** Removes the assignment, saves, fires `changed` [PL §6.8]. */
  unsetType(name: string): void | Promise<void>;
  /** Writes `<configDir>/types.json` as `{ "types": {…} }` [VF §1.8]. */
  save(): Promise<void>;
}

/** Boot-phase calls `App` makes on the property type manager. */
export interface MetadataTypeManagerBoot {
  /** Phase 3, before built-ins register. Reads `types.json`; a fresh vault gets `aliases`, `cssclasses`, `tags` [PL §4.1 step 5, §6.8]. */
  load(): Promise<void>;
}

/** `new MetadataTypeManager(app)`. May read `app.vault`; registers the built-in widgets. */
export type MetadataTypeManagerConstructor = new (app: AppInternal) => MetadataTypeManager & MetadataTypeManagerBoot;
