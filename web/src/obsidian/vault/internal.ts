// Seams owned by vault/: the HTTP adapter, the vault's undocumented members and the file manager's.
// Types only. Spec references: PL = design/compat/plugin-loader.md, VF = vault-format.md,
// PS = plugin-surface.md, ARCH = design/architecture.md. "LOAD PATH" marks a member that an
// acceptance plugin reaches before its `onload` has settled.
import type * as O from 'obsidian';
import type { ServerApi, TreeEntry } from '../../server/api';
import type { AppInternal, EventsOn } from '../internal';

// ---------------------------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------------------------

/** Error shape every rejected adapter call carries; `code` is a server code (ENOENT, EEXIST, ECONFLICT, …) [PL §4.7]. */
export interface AdapterError extends Error {
  /** A server error code; `Plugin.loadData` tests for `"ENOENT"` [PL §4.7]. */
  code: string;
}

/** UTF-8 text of config files fetched before the App exists, keyed by vault path; `null` = file missing [ARCH start-up 2]. */
export type PrefetchedFiles = Awaited<ReturnType<ServerApi['readMany']>>;

/**
 * `app.vault.adapter`: a `DataAdapter` over `ServerApi`. It is neither a `FileSystemAdapter` nor a
 * `CapacitorAdapter` instance [PL §7.4]. Unlike the vault it sees dot paths (`.obsidian/…`) [VF §2.1].
 *
 * Behaviour the rest of the host relies on:
 * - `read`/`readBinary`/`stat`-less calls on a missing file reject with an {@link AdapterError} whose
 *   `code` is `'ENOENT'`; `Plugin.loadData` maps exactly that to `null` [PL §4.7]. LOAD PATH (7 plugins call `loadData`).
 * - `write`/`writeBinary`/`append` store the `mtime` (and `ctime`) passed in `DataWriteOptions`, and
 *   `stat` afterwards reports exactly that value; `Plugin.saveData` depends on it [PL §4.7].
 * - `list` returns full vault paths, dot entries included [VF §2.1].
 */
export interface HttpAdapter extends O.DataAdapter {
  /** Read by Templater (`tp.file.path()` on the mobile profile) and Kanban; any stable string, never a real OS path [PS §2]. */
  basePath: string;
  /** Templater reads `adapter.fs.uri` next to `basePath` on the mobile profile; only `uri` is observed [PS §2]. */
  fs: { uri: string };
}

/** Boot-phase calls `App` makes on the adapter. */
export interface HttpAdapterBoot {
  /**
   * Phase 3. Seeds a one-shot cache with the prefetched config files: the first `read` or `exists` of
   * a primed path is answered from it without a request, and the entry is dropped on that first use
   * or when a change event for the path arrives. A `null` entry is a known-missing file: `exists`
   * answers `false` and `read` rejects with `code: 'ENOENT'`. `stat` always asks the server (the
   * prefetch carries `mtime` and `size` but no `ctime`) [ARCH start-up 3].
   */
  prime(files: PrefetchedFiles): void;
}

/** `new HttpAdapter(api)`; performs no request. */
export type HttpAdapterConstructor = new (api: ServerApi) => HttpAdapter & HttpAdapterBoot;

// ---------------------------------------------------------------------------------------------
// Vault config
// ---------------------------------------------------------------------------------------------

/**
 * Keys of `vault.config` with a known type (defaults: PL §6.10, VF §1.2). Only keys that differ from the
 * defaults are present on the object, and unknown keys are preserved, hence the index signature.
 * Keys read by acceptance plugins: `newFileLocation`, `openBehavior`, `vimMode` (Templater);
 * `smartIndentList`, `useMarkdownLinks`, `useTab`, `rightToLeft` (Kanban); `userIgnoreFilters` (Copilot);
 * `defaultViewMode` (Calendar).
 */
export interface VaultConfig {
  /** Default `false`: rewrite links on rename without asking [VF §1.2]. */
  alwaysUpdateLinks?: boolean;
  /** Default `"root"`. Templater reads it [VF §1.2]. */
  newFileLocation?: 'root' | 'current' | 'folder';
  /** Default `"/"`; used when `newFileLocation` is `folder` [VF §1.2]. */
  newFileFolderPath?: string;
  /** Default `"/"`; `./x` is relative to the note [VF §1.2]. */
  attachmentFolderPath?: string;
  /** Default `false` (wikilinks). Kanban reads it [VF §1.2]. */
  useMarkdownLinks?: boolean;
  /** Default `"shortest"` [VF §1.2]. */
  newLinkFormat?: 'shortest' | 'relative' | 'absolute';
  /** Default `false` [VF §1.2]. */
  showUnsupportedFiles?: boolean;
  /** Default `null`: "Excluded files". Copilot reads it [VF §1.2]. */
  userIgnoreFilters?: string[] | null;
  /** Default `true` [VF §1.2]. */
  promptDelete?: boolean;
  /** Default `"system"`; HakDoc treats it as `local` [VF §1.2]. */
  trashOption?: 'system' | 'local' | 'none';
  /** Default `"ask"` [VF §1.2]. */
  deleteUnlinkedAttachments?: 'ask' | 'always' | 'never';
  /** Default `""` (restore layout). Templater reads it [VF §1.2]. */
  openBehavior?: string;
  /** Default `true` [VF §1.2]. */
  focusNewTab?: boolean;
  /** Default `"source"`. Calendar reads it [VF §1.2]. */
  defaultViewMode?: 'source' | 'preview';
  /** Default `true` [VF §1.2]. */
  livePreview?: boolean;
  /** Default `true`; body class `show-inline-title` [VF §1.2]. */
  showInlineTitle?: boolean;
  /** Default `true` [VF §1.2]. */
  readableLineLength?: boolean;
  /** Default `false` [VF §1.2]. */
  strictLineBreaks?: boolean;
  /** Default `"visible"` [VF §1.2]. */
  propertiesInDocument?: 'visible' | 'hidden' | 'source';
  /** Default `true` [VF §1.2]. */
  foldHeading?: boolean;
  /** Default `true` [VF §1.2]. */
  foldIndent?: boolean;
  /** Default `false` [VF §1.2]. */
  showLineNumber?: boolean;
  /** Default `true` [VF §1.2]. */
  showIndentGuide?: boolean;
  /** Default `false`. Kanban reads it [VF §1.2]. */
  rightToLeft?: boolean;
  /** Default `true` [VF §1.2]. */
  autoPairBrackets?: boolean;
  /** Default `true` [VF §1.2]. */
  autoPairMarkdown?: boolean;
  /** Default `true`. Kanban reads it [VF §1.2]. */
  smartIndentList?: boolean;
  /** Default `true`. Kanban reads it [VF §1.2]. */
  useTab?: boolean;
  /** Default `4`; also `--indent-size` on `body` [VF §1.2]. */
  tabSize?: number;
  /** Default `true` [VF §1.2]. */
  autoConvertHtml?: boolean;
  /** Default `true` [VF §1.2]. */
  spellcheck?: boolean;
  /** Default `false`. Templater reads it [VF §1.2]. */
  vimMode?: boolean;
  /** Round-tripped object [VF §1.2]. */
  pdfExportSettings?: Record<string, unknown>;
  /** Default `false` [VF §1.2]. */
  uriCallbacks?: boolean;
  /** Default `"command-palette:open"` [VF §1.2]. */
  mobilePullAction?: string;
  /** Default `""` [VF §1.2]. */
  mobileQuickRibbonItem?: string;
  /** Default: 21 `editor:*` command ids [VF §1.2]. */
  mobileToolbarCommands?: string[];
  /** Default `true`; desktop only, ignored [VF §1.2]. */
  settingsPopoutWindow?: boolean;
  // The 15 appearance keys: saved to appearance.json, everything else to app.json [PL §6.10, VF §1.2].
  /** Appearance key. Default `"system"`; `obsidian` = dark, anything else = light [VF §1.2]. */
  theme?: 'system' | 'obsidian' | 'moonstone' | string;
  /** Appearance key. Default `""`: community theme name [VF §1.2]. */
  cssTheme?: string;
  /** Appearance key. Default `[]`: snippet names without `.css` [VF §1.2]. */
  enabledCssSnippets?: string[];
  /** Appearance key. Default `""` [VF §1.2]. */
  accentColor?: string;
  /** Appearance key. Legacy seed for the per-device font size [VF §1.2]. */
  baseFontSize?: number;
  /** Appearance key. Default `false` [VF §1.2]. */
  baseFontSizeAction?: boolean;
  /** Appearance key. Default `""` [VF §1.2]. */
  interfaceFontFamily?: string;
  /** Appearance key. Default `""`; legacy `editorFontFamily` migrates here [VF §1.2]. */
  textFontFamily?: string;
  /** Appearance key. Default `""` [VF §1.2]. */
  monospaceFontFamily?: string;
  /** Appearance key. Default `false`; ignored [VF §1.2]. */
  translucency?: boolean;
  /** Appearance key. Default `null`; ignored [VF §1.2]. */
  nativeMenus?: boolean | null;
  /** Appearance key. Default `true`; body class `show-view-header` [VF §1.2]. */
  showViewHeader?: boolean;
  /** Appearance key. Default `true`; always materialised on load [VF §1.2]. */
  showRibbon?: boolean;
  /** Appearance key. Default `true`; body class `is-floating-nav` [VF §1.2]. */
  floatingNavigation?: boolean;
  /** Appearance key. Default `true`; body class `auto-full-screen` [VF §1.2]. */
  autoFullScreen?: boolean;
  [key: string]: unknown;
}

/** The exact appearance-key list, for whoever splits the store on save [PL §6.10]. */
export type AppearanceConfigKey =
  | 'accentColor'
  | 'theme'
  | 'cssTheme'
  | 'enabledCssSnippets'
  | 'showViewHeader'
  | 'showRibbon'
  | 'nativeMenus'
  | 'translucency'
  | 'textFontFamily'
  | 'interfaceFontFamily'
  | 'monospaceFontFamily'
  | 'baseFontSize'
  | 'baseFontSizeAction'
  | 'floatingNavigation'
  | 'autoFullScreen';

// ---------------------------------------------------------------------------------------------
// Vault
// ---------------------------------------------------------------------------------------------

/**
 * Vault events with their argument lists. The first four are public; the rest were registered at
 * runtime on the observed app [PL §6.10]. Plugins also use arbitrary names of their own on any
 * `Events` object, which {@link EventsOn} admits through its catch-all overload.
 */
export interface VaultEventMap {
  /** Public. Also fired once per pre-existing folder and file by `populate` at start-up [PL §4.1]. */
  create: [file: O.TAbstractFile];
  /** Public [PL §6.10]. */
  modify: [file: O.TAbstractFile];
  /** Public [PL §6.10]. */
  delete: [file: O.TAbstractFile];
  /** Public. A remote delete directly followed by a create with equal size and mtime is reported as this [ARCH data flow]. */
  rename: [file: O.TAbstractFile, oldPath: string];
  /** `setConfig` changed or removed a key, or an external change to app.json/appearance.json did [PL §6.10, VF §1.1]. */
  'config-changed': [key: string];
  /**
   * Low-level path event, dot paths included: fired for every change the server reports, own writes
   * included (consumers compare modification times). `plugins.onRaw` and `internalPlugins.onRaw`
   * listen to it for `data.json` / `<core id>.json` [PL §4.7, §6.1, §6.4].
   */
  raw: [path: string];
  /** Observed by name only [PL §6.10]. */
  closed: [];
  /** Observed by name only [PL §6.10]. */
  unreadable: unknown[];
  /** Observed by name only [PL §6.10]. */
  'external-watch': unknown[];
}

/** `app.vault` as the host sees it. Everything below is absent from the public typings. */
export interface VaultInternal extends O.Vault {
  /** Narrowed: always the HTTP adapter [PL §7.4]. LOAD PATH (Dataview, Templater, Kanban, Copilot read `vault.adapter`). */
  adapter: HttpAdapter;
  /** Public `on` plus the undocumented names plus arbitrary plugin-defined names [PL §6.10]. */
  on: O.Vault['on'] & EventsOn<VaultEventMap>;

  /** appearance.json overlaid by app.json; only non-default keys, `showRibbon` always materialised. Kanban proxies it [PL §6.10, ED §3.6]. */
  config: VaultConfig;
  /** Path → file or folder for everything in the tree [PL §6.10]. */
  fileMap: Record<string, O.TAbstractFile>;

  /** `config[key]`, else the built-in default, else `undefined`; arrays and objects as deep copies. Must read through `this.config` (Kanban's proxy) [PL §6.10, ED §3.6]. */
  getConfig<K extends keyof VaultConfig & string>(key: K): VaultConfig[K];
  getConfig(key: string): unknown;
  /** No-op when strictly identical; `undefined` deletes; schedules the ~1 s save and fires `config-changed` [PL §6.10]. */
  setConfig(key: string, value: unknown): void;
  /** Applies a per-device config-dir override [PL §6.10, VF §1.1]. */
  setConfigDir(configDir: string): void;

  /** `<configDir>/<name>.json` [PL §6.10]. */
  getConfigFile(name: string): string;
  /** Parsed `<configDir>/<name>.json`; `null` when missing, unparseable content is logged and yields `null` [PL §6.10, VF §1.1]. */
  readConfigJson(name: string): Promise<unknown | null>;
  /** Writes `<configDir>/<name>.json` as 2-space JSON without trailing newline; third argument observed by arity only [PL §6.10, VF §1.1]. */
  writeConfigJson(name: string, data: unknown, options?: unknown): Promise<void>;
  /** Removes `<configDir>/<name>.json` [PL §6.10]. */
  deleteConfigJson(name: string): Promise<void>;
  /** Parsed plugin data file at the given path; observed by name and arity only [PL §6.10]. */
  readPluginData(path: string): Promise<unknown | null>;
  /** Observed by name and arity only [PL §6.10]. */
  writePluginData(path: string, data: unknown, options?: unknown): Promise<void>;
  /** Parsed JSON at any adapter path, `null` when missing [PL §6.10]. */
  readJson(path: string): Promise<unknown | null>;
  /** Third argument observed by arity only; `Plugin.saveData` passes `{mtime}` through here or through the adapter [PL §4.7, §6.10]. */
  writeJson(path: string, data: unknown, options?: O.DataWriteOptions): Promise<void>;
  /** Raw text through the adapter, dot paths allowed; observed by name and arity only [PL §6.10]. */
  readRaw(path: string): Promise<string>;
  /** Adapter-level existence test; Templater awaits `vault.exists(path)` [PL §6.10, PS §4.5]. */
  exists(path: string, sensitive?: boolean): Promise<boolean>;
  /** Observed by name and arity only [PL §6.10]. */
  checkPath(path: string): unknown;

  /** `<base>.<ext>`, or with ` 1`, ` 2`, … before the extension when taken; synchronous (Templater uses the result unawaited) [VF §2.7, PS §4.5]. */
  getAvailablePath(pathWithoutExtension: string, extension: string): string;
  /** Kanban calls `(basename, extension, sourceFile)` and awaits a vault path; creates the attachment folder [VF §2.7, PS §4.5]. */
  getAvailablePathForAttachments(basename: string, extension: string, sourceFile: O.TFile | null): Promise<string>;
  /** Case-insensitive `getAbstractFileByPath`; Templater [PS §4.5]. */
  getAbstractFileByPathInsensitive(path: string): O.TAbstractFile | null;
}

/** Boot-phase calls `App` makes on the vault, in phase order. */
export interface VaultBoot {
  /**
   * Phase 3. Reads `appearance.json` then `app.json` into `config` (app.json wins), migrates
   * `editorFontFamily`, materialises `showRibbon`, schedules a save [PL §6.10]. Fires no event.
   */
  loadConfig(): Promise<void>;
  /**
   * Phase 6. Builds the tree from the prefetched entries (parents before children) and fires `create`
   * synchronously for every folder and file, in entry order [PL §4.1 step 8]. Before this call
   * `getFiles()` is `[]` and `getRoot()` is an empty root; change events that arrived since
   * construction are applied right after.
   */
  populate(entries: TreeEntry[]): void;
}

/**
 * `new Vault(app, adapter, name)`. May read `app.api` and `app.events` only. It subscribes to
 * `app.events` here: `raw` fires from this moment on, tree changes are queued until `populate`.
 */
export type VaultConstructor = new (app: AppInternal, adapter: HttpAdapter, name: string) => VaultInternal & VaultBoot;

// ---------------------------------------------------------------------------------------------
// File manager
// ---------------------------------------------------------------------------------------------

/** `app.fileManager` beyond the public typings. */
export interface FileManagerInternal extends O.FileManager {
  /** Kanban calls `(folder, basename)` and awaits the new `TFile` [PS §4.5]. LOAD PATH (Kanban, static inference). */
  createNewMarkdownFile(folder: O.TFolder, filename?: string): Promise<O.TFile>;
  /** Older name of the public `promptForDeletion`; Calendar 1.5.10 calls it with one file and ignores the result [PL §7.3]. */
  promptForFileDeletion(file: O.TAbstractFile): Promise<unknown>;
}

/** `new FileManager(app)`. May read `app.vault`; reaches `metadataCache` and `workspace` lazily. */
export type FileManagerConstructor = new (app: AppInternal) => FileManagerInternal;
