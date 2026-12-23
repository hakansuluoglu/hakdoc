// Source of truth for every seam the public typings do not cover (design/architecture.md, principle 2).
// The per-owner contracts live next to their owners (<owner>/internal.ts) and are re-exported here;
// this file composes them into `AppInternal` and the boot contract. The human-readable agreement,
// with the boot call list and the tables, is design/seams.md.
//
// Everything here is a type except the narrowing helpers at the bottom, which are identity functions.
// This module is not part of the `obsidian` module handed to plugins: never re-export it from index.ts.
//
// Spec references: PL = design/compat/plugin-loader.md, ED = editor.md, PS = plugin-surface.md,
// DC = dom-and-css.md, VF = vault-format.md, MD = markdown.md, GD = globals-and-dom.md,
// ARCH = design/architecture.md.
import type * as O from 'obsidian';
import type { ServerApi } from '../server/api';
import type { ServerEvents } from '../server/events';
import type {
  EditorInternal,
  EditorSuggestManagerConstructor,
  FoldManager,
  FoldManagerConstructor,
  MarkdownViewInternal,
  MobileToolbar,
  MobileToolbarConstructor,
} from './editor/internal';
import type { EmbedRegistry, EmbedRegistryConstructor } from './markdown/internal';
import type {
  MetadataCacheConstructor,
  MetadataCacheInternal,
  MetadataTypeManager,
  MetadataTypeManagerConstructor,
} from './metadata/internal';
import type {
  AppBoot,
  AppCli,
  AppCliConstructor,
  AppOptions,
  AppOwnMembers,
  CommandManager,
  CommandManagerConstructor,
  CustomCss,
  CustomCssConstructor,
  HotkeyManager,
  HotkeyManagerConstructor,
  InternalPluginManager,
  InternalPluginManagerConstructor,
  PluginInternal,
  PluginManager,
  PluginManagerConstructor,
  SecretStorageConstructor,
  SettingModal,
  SettingModalConstructor,
} from './plugin/internal';
import type {
  FileManagerConstructor,
  FileManagerInternal,
  HttpAdapterConstructor,
  VaultConstructor,
  VaultInternal,
} from './vault/internal';
import type {
  DragManager,
  DragManagerConstructor,
  MobileNavbar,
  MobileNavbarConstructor,
  MobileQuickActions,
  MobileQuickActionsConstructor,
  MobileTabSwitcher,
  MobileTabSwitcherConstructor,
  StatusBar,
  StatusBarConstructor,
  ViewRegistry,
  ViewRegistryConstructor,
  WorkspaceAnyPhase,
  WorkspaceConstructor,
  WorkspaceInternal,
  WorkspaceLeafInternal,
} from './workspace/internal';

export type * from './editor/internal';
export type * from './markdown/internal';
export type * from './metadata/internal';
export type * from './plugin/internal';
export type * from './ui/internal';
export type * from './vault/internal';
export type * from './workspace/internal';

// ---------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------

/** Argument tuple of event `K` in an event map (`{ name: [arg, …] }`). */
export type EventArgs<M, K extends keyof M> = M[K] extends unknown[] ? M[K] : never;

/**
 * Type of `on` for a host `Events` object with known event map `M`: the known names with their
 * argument lists, then any other name. The catch-all is part of the contract, not a convenience:
 * plugins subscribe to and trigger names of their own on the workspace, the vault and the metadata
 * cache (`dataview:index-ready`, `templater:all-templates-executed`, `parse-style-settings`, …), so
 * `Events` must carry arbitrary names and argument lists [PS §4.6].
 */
export interface EventsOn<M> {
  <K extends keyof M & string>(name: K, callback: (...args: EventArgs<M, K>) => any, ctx?: any): O.EventRef;
  (name: string, callback: (...data: any[]) => any, ctx?: any): O.EventRef;
}

// ---------------------------------------------------------------------------------------------
// base/ (implemented in the stage before this one; listed so every owner sees the same shape)
// ---------------------------------------------------------------------------------------------

/** What `Events.on` really returns; `Component.registerEvent(ref)` registers `ref.e.offref(ref)` [PL §5.1]. LOAD PATH (`registerEvent`: five plugins). */
export interface EventRefInternal extends O.EventRef {
  /** The `Events` object it was registered on [PL §5.1]. LOAD PATH (`Component.registerEvent` calls `ref.e.offref(ref)`: five plugins). */
  e: O.Events;
  /** Event name [PL §5.1]. */
  name: string;
  /** The listener [PL §5.1]. */
  fn: (...data: any[]) => any;
  /** `this` for the listener [PL §5.1]. */
  ctx: unknown;
}

/** `Events` own state [PL §5.1]. */
export interface EventsInternal extends O.Events {
  /** Name → refs in registration order; an emptied array is deleted [PL §5.1]. */
  _: Record<string, EventRefInternal[]>;
  /** Calls one listener; a listener exception is rethrown asynchronously so the others still run [PL §5.1]. */
  tryTrigger(ref: EventRefInternal, args: unknown[]): void;
}

/** `Component` own state [PL §5.1]. Kanban reads `_loaded` on its plugin [PS §5]. */
export interface ComponentState {
  /** Set before `onload` runs, cleared before unload work starts [PL §5.1-5.2]. */
  _loaded: boolean;
  /** Cleanup callbacks, run last-registered-first on unload [PL §5.1]. */
  _events: Array<() => unknown>;
  /** Children, unloaded last-added-first [PL §5.1]. */
  _children: O.Component[];
}

/** A `Component` with its own state and its one undocumented method visible. */
export interface ComponentInternal extends O.Component, ComponentState {
  /** Registers `handler.scope.unregister(handler)` as a cleanup; `handler` is what `Scope.register` returned [PL §5.1]. */
  registerScopeEvent(handler: O.KeymapEventHandler): void;
}

/** A handler returned by `Scope.register` [PL §6.12]. */
export interface KeymapEventHandlerInternal extends O.KeymapEventHandler {
  /** The listener passed to `register` [PL §6.12]. */
  func: O.KeymapEventListener;
}

/** `Scope` beyond the typings; `app.scope` is the root one [PL §6.12]. */
export interface ScopeInternal extends O.Scope {
  /** Registered handlers in order [PL §6.12]. LOAD PATH (Kanban's suggest constructor unregisters every entry of `this.scope.keys`; plugins: call site). */
  keys: KeymapEventHandlerInternal[];
  /** Constructor argument [PL §6.12]. */
  parent: O.Scope | undefined;
  /** Runs the first matching handler; observed by name and arity only [PL §6.12]. */
  handleKey(evt: KeyboardEvent, ctx: O.KeymapContext): unknown;
  /** Observed by name and arity only [PL §6.12]. */
  setTabFocusContainerEl(el: HTMLElement | null): void;
}

/** `app.keymap` beyond the typings [PL §6.12]. */
export interface KeymapInternal extends O.Keymap {
  /** `app.scope` [PL §6.12]. */
  rootScope: O.Scope;
  /** Currently held modifiers, in the compiled string form; observed by name only [PL §6.12]. */
  modifiers: unknown;
  /** Observed by name only; optional because HakDoc has a single window [PL §6.12]. */
  windowScopes?: unknown;
  /** Returns `rootScope` [PL §6.12]. */
  getRootScope(): O.Scope;
  /** Whether a modifier is held [PL §6.12]. */
  hasModifier(modifier: O.Modifier): boolean;
  /** Compares the held modifiers with a compiled string [PL §6.12]. */
  matchModifiers(modifiers: string | null): boolean;
  /** Records the modifiers of an event [PL §6.12]. */
  updateModifiers(evt: KeyboardEvent | MouseEvent): void;
  /** Dispatches a key event to the scope stack [PL §6.12]. */
  onKeyEvent(evt: KeyboardEvent): void;
}

/**
 * Statics of the exported `Keymap` class [PL §6.12]. `isModifier` and `isModEvent` are public; the
 * rest is observed by name only, so the parameter lists are ours. `init` and `global` are optional
 * because nothing in the specs says what they are.
 */
export interface KeymapStatics {
  /** Public (typings) [PL §6.12]. */
  isModifier(evt: MouseEvent | TouchEvent | KeyboardEvent, modifier: O.Modifier): boolean;
  /** Public (typings); Tasks, Kanban and Copilot call it [PL §6.12, PS §3]. */
  isModEvent(evt?: O.UserEvent | null): O.PaneType | boolean;
  /** Observed by name only: whether a handler's `{modifiers, key}` matches a key context [PL §6.12]. */
  isMatch(info: O.KeymapInfo, ctx: O.KeymapContext): boolean;
  /** Observed by name only: the compiled modifier string of an event [PL §6.12]. */
  getModifiers(evt: KeyboardEvent | MouseEvent | TouchEvent): string;
  /** Observed by name only: `Modifier[]` to the compiled string form stored in `handler.modifiers` (`Mod` becomes `Meta` on macOS) [PL §6.12]. */
  compileModifiers(modifiers: O.Modifier[]): string;
  /** Observed by name only: the inverse of `compileModifiers` [PL §6.12]. */
  decompileModifiers(modifiers: string): O.Modifier[];
  /** Observed by name only: whether a key name is itself a modifier key [PL §6.12]. */
  isModifierKey(key: string): boolean;
  /** Observed by name only [PL §6.12]. */
  init?(...args: unknown[]): unknown;
  /** Observed by name only [PL §6.12]. */
  global?: unknown;
}

/** `new Scope(parent?)` (public). */
export type ScopeConstructor = new (parent?: O.Scope) => ScopeInternal;

/** Boot-phase calls `App` makes on the keymap. */
export interface KeymapBoot {
  /** Phase 3, when the shell is mounted. Starts dispatching the window's `keydown` events (capture phase) to the scope stack and tracking modifiers; returns the function that stops it [PL §6.12]. */
  listen(win?: Window): () => void;
}

/** `new Keymap(rootScope)` with `app.scope`. Nothing listens until `listen(win)` is called. The class also carries {@link KeymapStatics}. */
export type KeymapConstructor = (new (rootScope: O.Scope) => KeymapInternal & KeymapBoot) & KeymapStatics;

// ---------------------------------------------------------------------------------------------
// Internal (core) plugins
// ---------------------------------------------------------------------------------------------

/** The 30 core plugin ids of the observed app; `core-plugins.json` is keyed by them [PL §6.4, VF §1.3]. */
export type CorePluginId =
  | 'file-explorer'
  | 'global-search'
  | 'switcher'
  | 'graph'
  | 'backlink'
  | 'canvas'
  | 'outgoing-link'
  | 'tag-pane'
  | 'footnotes'
  | 'properties'
  | 'page-preview'
  | 'daily-notes'
  | 'templates'
  | 'note-composer'
  | 'command-palette'
  | 'slash-command'
  | 'editor-status'
  | 'bookmarks'
  | 'zk-prefixer'
  | 'random-note'
  | 'outline'
  | 'word-count'
  | 'slides'
  | 'audio-recorder'
  | 'workspaces'
  | 'file-recovery'
  | 'publish'
  | 'sync'
  | 'bases'
  | 'webviewer';

/** The ids that are on by default in a fresh vault [PL §6.4, VF §1.3]. */
export type CorePluginDefaultOnId =
  | 'file-explorer'
  | 'global-search'
  | 'switcher'
  | 'graph'
  | 'backlink'
  | 'canvas'
  | 'outgoing-link'
  | 'tag-pane'
  | 'properties'
  | 'page-preview'
  | 'daily-notes'
  | 'templates'
  | 'note-composer'
  | 'command-palette'
  | 'editor-status'
  | 'bookmarks'
  | 'outline'
  | 'word-count'
  | 'file-recovery'
  | 'sync'
  | 'bases';

/**
 * Core plugins the reference app does not have: HakDoc's own features that are built the same way
 * (seams Decision 30). Their ids start with `hakdoc-`, so they can never collide with a reference id
 * or a community plugin's, and every one of them is on by default.
 */
export type HakdocCorePluginId = 'hakdoc-agent';

/**
 * What `web/src/core/<id>/index.ts` default-exports [ARCH internal plugins]. A core feature is an
 * ordinary `Plugin` subclass written against the public API. `create` runs once at registration,
 * whether or not the plugin is enabled, so `internalPlugins.plugins[id].instance` always exists;
 * `onload` runs on enable. `manifest` is `{ id, name, description, author: '', version: <app
 * version>, minAppVersion: <app version> }` without `dir`: for such an instance `loadData` /
 * `saveData` read and write `<configDir>/<id>.json` [PL §6.4].
 */
export interface InternalPluginDefinition {
  /** One of the 30 observed ids, so `core-plugins.json` stays interchangeable [PL §6.4], or one of HakDoc's own. */
  id: CorePluginId | HakdocCorePluginId;
  /** Display name [PL §6.4]. */
  name: string;
  /** Shown in settings [PL §6.4]. */
  description?: string;
  /** Enabled when `core-plugins.json` has no entry for the id; must match {@link CorePluginDefaultOnId} (HakDoc's own ids are on) [ARCH internal plugins]. */
  defaultOn: boolean;
  /** Returns the `Plugin` subclass instance; must not touch the workspace layout or the file tree [ARCH internal plugins]. */
  create(app: O.App, manifest: O.PluginManifest): O.Plugin;
}

/**
 * Members third-party plugins read on a core plugin's instance, per id; a core plugin that exists
 * must provide its row [PL §6.4, PS §4.5]. Kanban and Calendar read `daily-notes` and `templates`
 * options, Kanban calls `openGlobalSearch`, Dataview reads `bookmarks.items`, `Plugin.registerBasesView`
 * forwards to `bases`. Methods without a stated use are observed by name and arity only.
 */
export interface CorePluginInstanceMembers {
  /** Calendar, Kanban and Templater read `options` [PL §6.4]. */
  'daily-notes': {
    options: { format?: string; folder?: string; template?: string; autorun?: boolean };
    getDailyNote(a: unknown): unknown;
    getFolder(): unknown;
    getFormat(): unknown;
    iterateDailyNotes(a: unknown): unknown;
  };
  /** Kanban reads `options` [PL §6.4]. */
  templates: {
    options: { folder?: string; dateFormat?: string; timeFormat?: string };
    insertTemplate(a: unknown): unknown;
    insertCurrentDate(a: unknown): unknown;
    insertCurrentTime(a: unknown): unknown;
  };
  /** Kanban calls `openGlobalSearch` [PL §6.4]. */
  'global-search': {
    openGlobalSearch(query: string): void;
    getGlobalSearchQuery(): string;
  };
  /** Observed by name and arity only [PL §6.4]. */
  'command-palette': {
    getCommands(): unknown;
  };
  /** Dataview reads `items` [PL §6.4, PS §4.5]. */
  bookmarks: {
    /** Dataview walks it, nested `group` items included (shape: VF §1.7 `BookmarkItem`). */
    items: unknown[];
    getBookmarks(): unknown;
    addItem(a: unknown, b: unknown): unknown;
    removeItem(a: unknown): unknown;
    openBookmark(a: unknown, b: unknown, c: unknown): unknown;
  };
  /** Observed by name and arity only [PL §6.4]. */
  workspaces: {
    saveWorkspace(name: unknown): unknown;
    loadWorkspace(name: unknown): unknown;
    deleteWorkspace(name: unknown): unknown;
  };
  /** `Plugin.registerBasesView` forwards here [PL §5.3, §6.4]. */
  bases: {
    registerView(id: string, registration: O.BasesViewRegistration): unknown;
    deregisterView(id: string): unknown;
  };
}

// ---------------------------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------------------------

/**
 * `app` as the host sees it: the official `App` plus every internal manager [PL §6] plus HakDoc's own
 * `api` and `events`. Members are grouped by the owner folder that implements them. Everything up to
 * and including `vault` exists when the constructor returns; the rest exists once `vault.loadConfig()`
 * has resolved, which is before any internal or community plugin code runs (design/seams.md).
 */
export interface AppInternal extends O.App, AppOwnMembers {
  // HakDoc's own.
  /** The connection to the server; owned by server/, not part of any observed shape [ARCH layout]. */
  api: ServerApi;
  /** The server's live change feed [ARCH data flow]. */
  events: ServerEvents;

  // base/
  /** Scope stack and modifier state [PL §6.12]. */
  keymap: KeymapInternal;
  /** The root scope [PL §6.12]. */
  scope: ScopeInternal;

  // vault/
  /** Config, adapter and undocumented helpers [PL §6.10]. LOAD PATH (all eight plugins). */
  vault: VaultInternal;
  /** Kanban and Calendar call undocumented members [PS §4.5]. */
  fileManager: FileManagerInternal;

  // metadata/
  /** Copilot calls undocumented members [PS §4.5]. */
  metadataCache: MetadataCacheInternal;
  /** Property types [PL §6.8]. LOAD PATH (Tasks, inside a try/catch). */
  metadataTypeManager: MetadataTypeManager;

  // workspace/
  /** Layout, ribbon, editor extensions, events [PL §6.11]. LOAD PATH (all eight plugins). */
  workspace: WorkspaceInternal;
  /** View types and file extensions [PL §6.7]. LOAD PATH (`Plugin.registerView`). */
  viewRegistry: ViewRegistry;
  /** `Plugin.addStatusBarItem` goes through it [PL §5.3, §6.9]. */
  statusBar: StatusBar;
  /** Kanban and Copilot read it [PL §6.9]. */
  dragManager: DragManager;
  /** Objects, never `null`: HakDoc always presents the mobile profile [PL §6.9, §7.4]. */
  mobileNavbar: MobileNavbar;
  /** An object, no observed member [PL §6.9]. */
  mobileTabSwitcher: MobileTabSwitcher;
  /** An object, no observed member [PL §6.9]. */
  mobileQuickActions: MobileQuickActions;

  // markdown/
  /** Embed creators by extension [PL §6.7]. LOAD PATH (Kanban). */
  embedRegistry: EmbedRegistry;

  // editor/
  /** Calendar and Kanban call `load` and `save` [PL §6.9]. */
  foldManager: FoldManager;
  /** Kanban calls `update()` [PS §2]. */
  mobileToolbar: MobileToolbar;

  // plugin/
  /** Community plugins [PL §6.1]. LOAD PATH (Kanban, Style Settings, Copilot). */
  plugins: PluginManager;
  /** Command registry [PL §6.2]. LOAD PATH (`Plugin.addCommand`; Style Settings calls `removeCommand`). */
  commands: CommandManager;
  /** Default and user hotkeys [PL §6.6]. */
  hotkeyManager: HotkeyManager;
  /** Dataview, Calendar, Kanban, Templater and Copilot read it [PL §6.4]. */
  internalPlugins: InternalPluginManager;
  /** The settings modal [PL §6.3]. LOAD PATH (`Plugin.addSettingTab`). */
  setting: SettingModal;
  /** Theme and snippets [PL §6.5]. LOAD PATH (`Plugin.loadCSS`). */
  customCss: CustomCss;
  /** CLI handler registry [PL §6.9]. LOAD PATH (Templater). */
  cli: AppCli;
}

// ---------------------------------------------------------------------------------------------
// Boot: construction by injection
// ---------------------------------------------------------------------------------------------

/** The seven owner folders of this stage. */
export type OwnerFolder = 'vault' | 'metadata' | 'ui' | 'workspace' | 'markdown' | 'editor' | 'plugin';

/**
 * Every class `App` constructs, handed in from outside so that `App` typechecks and tests without
 * the other owners' files. One composition module imports the real classes (paths in
 * design/seams.md). Listed in construction order; see each `XConstructor` for what the constructor
 * may read from `app`. General rule: a constructor stores `app`, performs no request, and reads only
 * `app.*` members constructed before it; everything else is reached lazily.
 */
export interface AppConstructors {
  // Constructed synchronously inside `new App(options, parts)`, in this order [PL §4.1 step 1-2].
  /** markdown/ — builds `app.embedRegistry` [seams.md construction list]. */
  EmbedRegistry: EmbedRegistryConstructor;
  /** workspace/ — builds `app.viewRegistry` [seams.md construction list]. */
  ViewRegistry: ViewRegistryConstructor;
  /** base/ — builds `app.scope` [seams.md construction list]. */
  Scope: ScopeConstructor;
  /** base/ — builds `app.keymap` [seams.md construction list]. */
  Keymap: KeymapConstructor;
  /** plugin/ — builds `app.commands` [seams.md construction list]. */
  CommandManager: CommandManagerConstructor;
  /** plugin/ — builds `app.hotkeyManager` [seams.md construction list]. */
  HotkeyManager: HotkeyManagerConstructor;
  /** workspace/ — builds `app.dragManager` [seams.md construction list]. */
  DragManager: DragManagerConstructor;
  /** plugin/ — builds `app.customCss` [seams.md construction list]. */
  CustomCss: CustomCssConstructor;
  /** The exported `RenderContext` class (bases/, still the skeleton) [seams.md construction list]. */
  RenderContext: new () => O.RenderContext;
  /** plugin/ — builds `app.secretStorage` [seams.md construction list]. */
  SecretStorage: SecretStorageConstructor;
  /** plugin/ — builds `app.cli` [seams.md construction list]. */
  AppCli: AppCliConstructor;
  /** vault/ — builds `app.vault.adapter` [seams.md construction list]. */
  HttpAdapter: HttpAdapterConstructor;
  /** vault/ — builds `app.vault` [seams.md construction list]. */
  Vault: VaultConstructor;
  // Constructed by `app.boot()` right after `vault.loadConfig()`, in this order [PL §4.1 step 3].
  /** editor/ — builds `app.workspace.editorSuggest` [seams.md construction list]. */
  EditorSuggestManager: EditorSuggestManagerConstructor;
  /** workspace/ — builds `app.workspace` [seams.md construction list]. */
  Workspace: WorkspaceConstructor;
  /** vault/ — builds `app.fileManager` [seams.md construction list]. */
  FileManager: FileManagerConstructor;
  /** workspace/ — builds `app.statusBar` [seams.md construction list]. */
  StatusBar: StatusBarConstructor;
  /** metadata/ — builds `app.metadataCache` [seams.md construction list]. */
  MetadataCache: MetadataCacheConstructor;
  /** metadata/ — builds `app.metadataTypeManager` [seams.md construction list]. */
  MetadataTypeManager: MetadataTypeManagerConstructor;
  /** editor/ — builds `app.foldManager` [seams.md construction list]. */
  FoldManager: FoldManagerConstructor;
  /** plugin/ — builds `app.internalPlugins` [seams.md construction list]. */
  InternalPluginManager: InternalPluginManagerConstructor;
  /** plugin/ — builds `app.plugins` [seams.md construction list]. */
  PluginManager: PluginManagerConstructor;
  /** plugin/ — builds `app.setting` [seams.md construction list]. */
  SettingModal: SettingModalConstructor;
  /** editor/ — builds `app.mobileToolbar` [seams.md construction list]. */
  MobileToolbar: MobileToolbarConstructor;
  /** workspace/ — builds `app.mobileNavbar` [seams.md construction list]. */
  MobileNavbar: MobileNavbarConstructor;
  /** workspace/ — builds `app.mobileTabSwitcher` [seams.md construction list]. */
  MobileTabSwitcher: MobileTabSwitcherConstructor;
  /** workspace/ — builds `app.mobileQuickActions` [seams.md construction list]. */
  MobileQuickActions: MobileQuickActionsConstructor;
}

/**
 * One function per owner that registers that owner's built-ins into the registries on `app`: view
 * types, embed creators, commands, protocol actions. `App` calls them once, in phase 3 after the
 * hotkeys are loaded and before any plugin, in the fixed order ui, workspace, markdown, editor,
 * plugin (vault and metadata have none today). What each must register is in its `XBuiltins` type.
 */
export type BuiltinRegistrar = (app: AppInternal) => void;

/** Second argument of `new App(options, parts)`. */
export interface AppParts {
  /** Every class `App` constructs [seams.md construction list]. */
  constructors: AppConstructors;
  /** One registrar per owner folder, all optional [seams.md boot]. */
  builtins: Partial<Record<OwnerFolder, BuiltinRegistrar>>;
  /** Default exports of `web/src/core/<id>/index.ts`, in the order they are to be enabled [seams.md boot]. */
  corePlugins: InternalPluginDefinition[];
}

/** `new App(options, parts)`: constructs the first group of {@link AppConstructors} and adds the body class `obsidian-app`; the platform classes are base/'s [GD §12.4]. */
export type AppConstructor = new (options: AppOptions, parts: AppParts) => AppInternal & AppBoot;

// ---------------------------------------------------------------------------------------------
// Narrowing helpers (identity functions; the only runtime code in the seam files)
// ---------------------------------------------------------------------------------------------

/**
 * Views a public object through its internal contract. Host code receives the official types
 * (`this.app: O.App`, `leaf: O.WorkspaceLeaf`, …) and calls this instead of casting by hand.
 */
export function asInternal(app: O.App): AppInternal;
export function asInternal(leaf: O.WorkspaceLeaf): WorkspaceLeafInternal;
export function asInternal(view: O.MarkdownView): MarkdownViewInternal;
export function asInternal(editor: O.Editor): EditorInternal;
export function asInternal(plugin: O.Plugin): PluginInternal;
export function asInternal(value: object): object {
  return value;
}

/**
 * Views the workspace with the split nullability it really has: `leftSplit`, `rightSplit`,
 * `rootSplit` and `floatingSplit` are `null` until `loadLayout` has run. Use it in any host code that
 * can run during a plugin's `onload`.
 */
export function anyPhase(workspace: O.Workspace): WorkspaceAnyPhase {
  return workspace as unknown as WorkspaceAnyPhase;
}
