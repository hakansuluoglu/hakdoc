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
  /** Ours: the first pass moved on; at most about ten per second, plus one per phase change [ARCH decisions after the foundation stage, 3]. */
  'index-progress': [progress: IndexProgress];
}

/** State of the first indexing pass, for the splash screen. Ours [ARCH decisions after the foundation stage, 3]. */
export interface IndexProgress {
  /** `idle` before `initialize()`, `cache` while the persisted cache is read, `index` while notes are fetched and parsed, `links` while links are resolved, `done` afterwards [ARCH decisions after the foundation stage, 3]. */
  phase: 'idle' | 'cache' | 'index' | 'links' | 'done';
  /** Markdown files that have an entry so far, adopted from the persisted cache or freshly parsed [ARCH decisions after the foundation stage, 3]. */
  done: number;
  /** Markdown files in the vault when the pass started [ARCH decisions after the foundation stage, 3]. */
  total: number;
  /** How many of `done` came from the persisted cache [ARCH decisions after the foundation stage, 3]. */
  cached: number;
}

/** One record of the `file` store: what the cache knows about a path [VF §4]. */
export interface FileCacheEntry {
  /** The server's modification time, so all clients agree [VF §4]. */
  mtime: number;
  /** Size in bytes; with `mtime` it decides whether the entry is reused [VF §4]. */
  size: number;
  /** Lower-case hex SHA-256 of the content; key of the shared metadata record. `''` for a file that is not Markdown: attachments are never downloaded just to hash them [VF §4]. */
  hash: string;
}

/** Result of `getBacklinksForFile`; Copilot iterates `data` as `[sourcePath, …]` entries and also takes its keys [PS §4.5]. */
export interface BacklinkResult {
  /** Source path → the references in that file which point at the target. Only the key side is observed [PS §4.5]. */
  data: Map<string, O.Reference[]>;
}

/** One entry of `getLinkSuggestions()`. Shape ours; no plugin of the acceptance set reads it [seams.md §1 metadata/]. */
export interface LinkSuggestion {
  /** The file the suggestion stands for; `null` for a link target that does not exist yet [seams.md §1 metadata/]. */
  file: O.TFile | null;
  /** Vault path of `file`, or the unresolved link path as written [seams.md §1 metadata/]. */
  path: string;
  /** Set when the entry stands for one of the file's `aliases` [seams.md §1 metadata/]. */
  alias?: string;
}

/** Entry of `getAllPropertyInfos()`: a property as seen across the vault. Shape ours beyond `{name, widget}` [PL §6.8]. */
export interface VaultPropertyInfo extends PropertyInfo {
  /** Number of notes whose frontmatter has the key [seams.md §1 metadata/]. */
  occurrences: number;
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

  // The members below are named in no spec and reached by no acceptance plugin. Each has the plain
  // meaning of its name; signatures and shapes are ours.
  /** Back-reference [seams.md §1 metadata/]. */
  app: AppInternal;
  /** `app.vault` [seams.md §1 metadata/]. */
  vault: O.Vault;
  /** Content hash → metadata; identical contents share one object [MD §6.5, VF §4]. */
  metadataCache: Record<string, O.CachedMetadata>;
  /** `true` once the first full pass has ended: every note has an entry, links are resolved, the first `resolved` has fired [ARCH decisions after the foundation stage, 3]. */
  initialized: boolean;
  /** Notes waiting to be read and parsed, or being parsed; `0` when the cache is current [seams.md §1 metadata/]. */
  inProgressTaskCount: number;
  /** State of the first pass, for the splash; event `index-progress` reports changes [ARCH decisions after the foundation stage, 3]. */
  indexProgress: IndexProgress;
  /** `true` when nothing is waiting to be parsed or resolved [seams.md §1 metadata/]. */
  isCacheClean(): boolean;
  /** Runs `callback` once the cache is clean: at once when it already is, otherwise right after the next `resolved` [seams.md §1 metadata/]. */
  onCleanCache(callback: () => void): void;
  /** Paths of every file that has a record, all extensions [seams.md §1 metadata/]. */
  getCachedFiles(): string[];
  /** Every file, every alias of a note, and every unresolved link target, for link completion [seams.md §1 metadata/]. */
  getLinkSuggestions(): LinkSuggestion[];
  /** Distinct text values the property has across the vault (list items counted singly), for value completion [seams.md §1 metadata/]. */
  getFrontmatterPropertyValuesForKey(key: string): string[];
  /** Lower-cased property key → name as first written, inferred or assigned widget, number of notes [PL §6.8]. */
  getAllPropertyInfos(): Record<string, VaultPropertyInfo>;
  /** Like `getTags()` for frontmatter tags only; Copilot calls it when present [plugins: Copilot]. */
  getFrontmatterTags(): Record<string, number>;
}

/** Boot-phase calls `App` makes on the metadata cache. */
export interface MetadataCacheBoot {
  /**
   * Phase 7, after `vault.populate`. Opens the IndexedDB cache, adopts every entry whose mtime and
   * size still match, fetches and parses the rest in batches off the main thread (`changed` per
   * parsed note), resolves the links of every note (`resolve` per note) and fires the first
   * `resolved`. Resolves after that, with `initialized === true`: the first full pass ends before
   * the layout loads. It never rejects; a note that could not be read is retried in the background.
   * Progress is in `indexProgress` / event `index-progress`
   * [ARCH decisions after the foundation stage, 3; PL §4.1 step 9].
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
  /**
   * Renders an editor for one value into `containerEl`, which the caller creates as
   * `div.metadata-property-value[data-property-type]`. The context is observed by arity only; its
   * shape here is ours, and the built-in widgets tolerate a missing or partial one [PL §6.8, DC §5.3].
   */
  render(containerEl: HTMLElement, value: unknown, ctx: PropertyRenderContext): PropertyWidgetComponent | void;
  /** Present on some widgets only: keys that always get this widget and cannot be given another [PL §6.8]. */
  reservedKeys?: string[];
}

/** Third argument of a property widget's `render`. Shape ours: the spec has the arity only [PL §6.8]. */
export interface PropertyRenderContext {
  /** The app: link navigation and value suggestions go through it [PL §6.8]. */
  app?: O.App;
  /** The property key being edited [PL §6.8]. */
  key?: string;
  /** Path of the note the property belongs to; `''` when there is none [PL §6.8]. */
  sourcePath?: string;
  /** Called with the new value each time the user commits a change (blur, Enter, a pill added or removed, a toggle) [PL §6.8]. */
  onChange?(value: unknown): void;
  /** Called when the widget gives focus back (Escape, or Enter in a one-line editor) [PL §6.8]. */
  blur?(): void;
  // The caller may carry more on the same object (its own editor, for instance); widgets ignore it.
  [extra: string]: unknown;
}

/** What a built-in property widget's `render` returns. Shape ours [PL §6.8]. */
export interface PropertyWidgetComponent {
  /** The widget id that rendered it [PL §6.8]. */
  type: string;
  /** The value container that was passed to `render` [DC §5.3]. */
  containerEl: HTMLElement;
  /** Moves keyboard focus into the editor; `end` puts the caret behind the text [PL §6.8]. */
  focus(mode?: 'start' | 'end' | 'both'): void;
  /** Shows another value without calling `onChange` (the note changed underneath) [PL §6.8]. */
  setValue(value: unknown): void;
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
