// Seams owned by plugin/: App's own undocumented members, the plugin host, commands, hotkeys,
// internal plugins, the settings modal, custom CSS, the CLI registry and secret storage.
// Types only. Spec references: PL = design/compat/plugin-loader.md, PS = plugin-surface.md,
// ED = editor.md, DC = dom-and-css.md, VF = vault-format.md, GD = globals-and-dom.md,
// ARCH = design/architecture.md.
// "LOAD PATH" marks a member that an acceptance plugin reaches before its `onload` has settled.
import type * as O from 'obsidian';
import type { ServerApi, TreeEntry } from '../../server/api';
import type { ServerEvents } from '../../server/events';
import type { AppInternal, ComponentInternal, ComponentState, EventsOn, InternalPluginDefinition } from '../internal';
import type { PrefetchedFiles } from '../vault/internal';

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

/**
 * A command object after `Plugin.addCommand` and `app.commands.addCommand` mutated it [PL §5.3-5.4]:
 * `id` is `<plugin id>:<id>`, `name` is `<plugin name>: <name>`, and when it has `editorCallback` or
 * `editorCheckCallback` the host has assigned `checkCallback` with a generated wrapper that returns
 * `null` without a usable active editor [ED §3.3]. The same object the plugin passed in is stored.
 */
export interface CommandInternal extends O.Command {
  /** Also puts the command into `editorCommands` [PL §5.4]. */
  showOnMobileToolbar?: boolean;
  /** Editor command stays available while the active editor is in reading mode [PL §5.4, ED §3.3]. */
  allowPreview?: boolean;
  /** Editor command stays available while focus is inside `.metadata-container` [PL §5.4, ED §3.3]. */
  allowProperties?: boolean;
}

/** `app.commands` [PL §6.2]. */
export interface CommandManager extends O.Events {
  /** Single event `changed`, fired on add and remove [PL §6.2]. */
  on: EventsOn<{ changed: [] }>;
  /** Back-reference [PL §6.2]. */
  app: AppInternal;
  /** Full id → command [PL §6.2]. */
  commands: Record<string, CommandInternal>;
  /** Full id → command, for editor commands and `showOnMobileToolbar` ones [PL §6.2]. */
  editorCommands: Record<string, CommandInternal>;
  /** Drops a `mobileOnly` command on a non-mobile host, wraps editor commands, stores, registers `hotkeys` as defaults, fires `changed` [PL §5.4]. LOAD PATH (`Plugin.addCommand`: Voice, Dataview, Calendar, Kanban, Style Settings). */
  addCommand(command: O.Command): void;
  /** Drops default hotkeys, deletes from both maps, fires `changed` [PL §6.2]. LOAD PATH (Style Settings, static inference). */
  removeCommand(id: string): void;
  /** `commands[id]`, `undefined` when unknown [PL §6.2]. */
  findCommand(id: string): CommandInternal | undefined;
  /** Commands without `checkCallback` plus those whose `checkCallback(true)` is truthy [PL §6.2]. */
  listCommands(): CommandInternal[];
  /** `false` for an unknown id, otherwise the result of `executeCommand`. Copilot calls it with one argument [PL §6.2]. */
  executeCommandById(id: string, event?: O.UserEvent | null): boolean;
  /**
   * Sets `app.lastEvent`, runs `checkCallback(false)` or `callback()`, returns `true`; `false` only when
   * the command threw. Kanban wraps this method on the instance after layout-ready, so
   * `executeCommandById`, hotkey dispatch and the palette must all call `this.executeCommand(…)`
   * [PL §6.2, PS §3.6].
   */
  executeCommand(command: CommandInternal, event?: O.UserEvent | null): boolean;
}

/** `new CommandManager(app)`. Stores `app` only. */
export type CommandManagerConstructor = new (app: AppInternal) => CommandManager;

// ---------------------------------------------------------------------------------------------
// Hotkeys
// ---------------------------------------------------------------------------------------------

/** `app.hotkeyManager` [PL §6.6, VF §1.5]. */
export interface HotkeyManager {
  /** Command id → default hotkeys [PL §6.6]. */
  defaultKeys: Record<string, O.Hotkey[]>;
  /** A copy of the user overrides (`hotkeys.json`); an entry replaces that command's defaults entirely [PL §6.6]. */
  readonly customKeys: Record<string, O.Hotkey[]>;
  /** Observed by name only: whether the lookup tables below are current [PL §6.6]. */
  baked: boolean;
  /** Observed by name only: compiled hotkeys, parallel to `bakedIds` [PL §6.6]. */
  bakedHotkeys: Array<{ modifiers: string | null; key: string | null }>;
  /** Observed by name only [PL §6.6]. */
  bakedIds: string[];
  /** User override or `undefined` [PL §6.6]. */
  getHotkeys(id: string): O.Hotkey[] | undefined;
  /** Stores a user override; `[]` means "no hotkey" [PL §6.6, VF §1.5]. */
  setHotkeys(id: string, hotkeys: O.Hotkey[]): void;
  /** Drops the user override [PL §6.6]. */
  removeHotkeys(id: string): void;
  /** Defaults or `undefined` [PL §6.6]. */
  getDefaultHotkeys(id: string): O.Hotkey[] | undefined;
  /** Called by `commands.addCommand` with the full id [PL §5.4]. */
  addDefaultHotkeys(id: string, hotkeys: O.Hotkey[]): void;
  /** Called by `commands.removeCommand` [PL §6.2, §6.6]. */
  removeDefaultHotkeys(id: string): void;
  /** Display string or `''` [PL §6.6]. */
  printHotkeyForCommand(id: string): string;
  /** Rebuilds the lookup tables [PL §6.6]. */
  bake(): void;
  /** Writes `<configDir>/hotkeys.json` [PL §6.6]. */
  save(): Promise<void>;
  /** The catch-all handler on `app.scope` (`modifiers: null, key: null`): first matching baked hotkey whose command executes consumes the event [PL §6.6, §6.12]. */
  onTrigger(evt: KeyboardEvent, ctx: O.KeymapContext): false | void;
}

/** Boot-phase calls `App` makes on the hotkey manager. */
export interface HotkeyManagerBoot {
  /** Phase 3, before built-ins register. Reads `hotkeys.json`; re-run by the manager itself when the file changes on disk [PL §4.1 step 5, §6.6]. */
  load(): Promise<void>;
}

/** `new HotkeyManager(app)`. May read `app.scope` (installs its catch-all handler there). */
export type HotkeyManagerConstructor = new (app: AppInternal) => HotkeyManager & HotkeyManagerBoot;

// ---------------------------------------------------------------------------------------------
// Community plugins
// ---------------------------------------------------------------------------------------------

/** A manifest as stored in `app.plugins.manifests`: `dir` is added by the host and never written [PL §2.2]. */
export interface PluginManifestInternal extends O.PluginManifest {
  /** Vault-relative plugin folder, e.g. `.obsidian/plugins/dataview` [PL §2.2]. */
  dir: string;
}

/** Own properties and prototype members of `Plugin` beyond the typings [PL §4.5, §4.7, §5.2-5.3]. */
export interface PluginInternal extends O.Plugin, ComponentState, Pick<ComponentInternal, 'registerScopeEvent'> {
  /** 0 until the first load/save; the mtime `saveData` passed to the adapter [PL §4.7]. */
  _lastDataModifiedTime: number;
  /** Set by `addSettingTab`, `null` otherwise [PL §5.2]. */
  settingTab: O.PluginSettingTab | null;
  /** Set by `unloadPlugin` right before `unload()`; `registerView`'s cleanup detaches leaves only when it is `true` [PL §4.2, §5.3]. */
  _userDisabled: boolean;
  /** 50 ms debounced external-change check, called by `plugins.onRaw` [PL §4.7]. */
  onConfigFileChange: O.Debouncer<[], void>;
  /** Injects `<dir>/styles.css` as `<style type="text/css">` right before `app.customCss.styleEl` and pushes the removal on the cleanup stack [PL §4.5]. */
  loadCSS(): Promise<void>;
  /** Does nothing (CodeMirror 5 legacy) [PL §5.3]. */
  registerCodeMirror(callback: (cm: unknown) => unknown): void;
  /** Bases formula function; registers nothing, pushes a no-op cleanup [PL §5.3]. */
  registerGlobalFunc(fn: unknown): void;
  /** Bases method function; registers nothing, pushes a no-op cleanup [PL §5.3]. */
  registerInstanceFunc(type: unknown, fn: unknown): void;
}

/** Entry of `app.plugins.updates` [PL §6.1]. */
export interface PluginUpdate {
  /** GitHub `owner/name` [PL §2.5]. */
  repo: string;
  /** Version the installer would fetch [PL §2.5]. */
  version: string;
  /** Manifest of that version [PL §2.5]. */
  manifest: O.PluginManifest;
}

/** `app.plugins` [PL §2, §4.2-4.3, §6.1]. */
export interface PluginManager extends O.Events {
  /** Single event `changed` (through the 0 ms `didChange` debounce) [PL §6.1]. */
  on: EventsOn<{ changed: [] }>;
  /** Back-reference [PL §6.1]. */
  app: AppInternal;
  /** Id → manifest with `dir`; keyed by `manifest.id`, not by folder name [PL §6.1]. */
  manifests: Record<string, PluginManifestInternal>;
  /** Id → loaded instance; set **before** `onload` runs. Read by Dataview, Kanban, Style Settings, Copilot [PL §4.3, §6.1]. LOAD PATH (Kanban, Style Settings, Copilot). */
  plugins: Record<string, O.Plugin>;
  /** Intent, not load success: ids stay even when a plugin fails or has no manifest. Kanban calls `.has(id)` [PL §2.3]. */
  enabledPlugins: Set<string>;
  /** Id → available update [PL §6.1]. */
  updates: Record<string, PluginUpdate>;
  /** Id while that plugin is being enabled, otherwise `null`; `workspace.onLayoutReady` records it per callback [PL §4.2, §4.4]. LOAD PATH (read by the workspace during every `onload`). */
  loadingPluginId: string | null;
  /** 1000 ms, does not restart on repeated calls [PL §6.1]. */
  requestSaveConfig: O.Debouncer<[], void>;
  /** 0 ms; fires `changed` [PL §6.1]. */
  didChange: O.Debouncer<[], void>;
  /** Per-device switch [PL §6.1, VF §1.11]. */
  autoCheckForUpdates: boolean;
  /** Timestamp of the last check [PL §6.1, VF §1.11]. */
  lastUpdateCheck: number;

  /** Lists the folders of `<configDir>/plugins` and fills `manifests` [PL §2.2]. */
  loadManifests(): Promise<void>;
  /** Reads one folder's manifest into `manifests`; observed by name and arity only [PL §6.1]. */
  loadManifest(dir: string): Promise<void>;
  /** Parsed and validated manifest of a folder with `dir` set, or `null` [PL §2.2]. */
  readManifest(dir: string): Promise<PluginManifestInternal | null>;
  /** The instance; the existing one if already loaded; `null` without a manifest; `undefined` in restricted mode [PL §4.2-4.3]. */
  loadPlugin(id: string, userInitiated?: boolean): Promise<O.Plugin | null | undefined>;
  /** Sets `_userDisabled`, calls `unload()` synchronously, deletes `plugins[id]` [PL §4.2]. */
  unloadPlugin(id: string, userInitiated?: boolean): Promise<void>;
  /** `<configDir>/plugins` [PL §6.1]. */
  getPluginFolder(): string;
  /** `false` without manifest, when refused, or for an `isDesktopOnly` plugin; never looks at restricted mode [PL §4.2]. */
  enablePlugin(id: string, userInitiated?: boolean): Promise<boolean>;
  /** Awaits `unloadPlugin`, fires `changed` [PL §4.2]. */
  disablePlugin(id: string, userInitiated?: boolean): Promise<void>;
  /** `enablePlugin(id, true)`; on `true` adds the id to `enabledPlugins` and schedules a save [PL §4.2]. */
  enablePluginAndSave(id: string): Promise<boolean>;
  /** Removes the id, schedules a save, then `disablePlugin(id, true)` [PL §4.2]. */
  disablePluginAndSave(id: string): Promise<void>;
  /** Disable-and-save, delete the folder, drop `manifests`/`updates` entries [PL §2.5]. */
  uninstallPlugin(id: string): Promise<void>;
  /** Instance or `null`. Calendar and Kanban [PL §4.2, §6.1]. */
  getPlugin(id: string): O.Plugin | null;
  /** Manifest or `null` [PL §6.1]. */
  getPluginManifest(id: string): PluginManifestInternal | null;
  /** Writes `community-plugins.json` now, as a 2-space array [PL §2.3]. */
  saveConfig(): Promise<void>;
  /** Observed by name only [PL §6.1]. */
  clearEnabledPlugins(): unknown;
  /** `true` when restricted mode is off (localStorage `enable-plugin-<appId>` is exactly `"true"`); takes no argument [PL §2.4]. */
  isEnabled(): boolean;
  /** Restricted-mode switch: stores the flag, then enables every enabled id in order or unloads everything [PL §2.4]. */
  setEnable(enabled: boolean): Promise<void>;
  /** Observed by name only [PL §6.1]. */
  checkForDeprecations(): unknown;
  /** Observed by name only [PL §6.1]. */
  isDeprecated(id: string): boolean;
  /** Asks the server-side installer, then re-reads the manifest; a loaded plugin is re-enabled as user-initiated [PL §2.5, VF §5.6]. */
  installPlugin(repo: string, version: string, manifest: O.PluginManifest): Promise<void>;
  /** Observed by name and arity only [PL §6.1]. */
  writePluginFiles(a: unknown, b: unknown): unknown;
  /** Observed by name and arity only [PL §6.1]. */
  isInstalled(a: unknown, b: unknown): boolean;
  /** Fills `updates` through the server-side installer [PL §2.5]. */
  checkForUpdates(silent: boolean): Promise<void>;
  /** Stores the per-device switch [PL §6.1]. */
  setAutomaticUpdateCheck(enabled: boolean): void;
  /** Vault `raw` listener: for `<plugin root>/<id>/data.json` of an enabled, loaded id it calls that instance's `onConfigFileChange` [PL §4.7]. */
  onRaw(path: string): void;
}

/** Boot-phase calls `App` makes on the community-plugin manager. */
export interface PluginManagerBoot {
  /**
   * Phase 5 (observed name). `loadManifests()`, read `community-plugins.json` into `enabledPlugins`,
   * then — unless restricted mode is on — `enablePlugin(id)` for every enabled id, strictly one at a
   * time in file order, each awaited (construct, `plugins[id] = instance`, `onload`, stylesheet).
   * A failing plugin never rejects this promise [PL §4.1 step 7, §4.6].
   */
  initialize(): Promise<void>;
}

/** `new PluginManager(app)`. May read `app.vault` (subscribes `onRaw` to `raw`) and `app.appId`. */
export type PluginManagerConstructor = new (app: AppInternal) => PluginManager & PluginManagerBoot;

// ---------------------------------------------------------------------------------------------
// Internal (core) plugins
// ---------------------------------------------------------------------------------------------

/**
 * `wrapper.instance`: in HakDoc the `Plugin` subclass instance made by the definition's `create`,
 * with the observed instance fields assigned onto it by the manager [PL §6.4]. It exists from
 * registration, enabled or not. Third-party plugins read `options` and call per-plugin methods on it
 * (see `CorePluginInstanceMembers` in ../internal).
 */
export interface InternalPluginInstance extends O.Plugin {
  /** Core id [PL §6.4]. */
  id: string;
  /** Display name [PL §6.4]. */
  name: string;
  /** Shown in settings [PL §6.4]. */
  description: string;
  /** From the definition [PL §6.4]. */
  defaultOn: boolean;
  /** Back-reference to the wrapper [PL §6.4]. */
  plugin: InternalPluginWrapper;
  /** Parsed `<configDir>/<id>.json`, `{}` until the plugin is enabled or when the file is missing; keys stay `undefined` until the user sets them. Assigned by the manager (see `InternalPluginManagerBoot`), so it is always an object [PL §6.4]. */
  options: Record<string, unknown>;
}

/** `app.internalPlugins.plugins[id]`: a `Component` [PL §6.4]. Kanban, Calendar and Dataview read `enabled` and `instance`. */
export interface InternalPluginWrapper extends ComponentInternal {
  /** Exists whether or not the plugin is enabled [PL §6.4]. */
  instance: InternalPluginInstance;
  /** Kanban and Calendar test it [PL §6.4]. */
  enabled: boolean;
  /** Back-reference [PL §6.4]. */
  manager: InternalPluginManager;
  /** Back-reference [PL §6.4]. */
  app: AppInternal;
  /** Observed by name only [PL §6.4]. */
  commands: unknown[];
  /** View type → creator [PL §6.4]. */
  views: Record<string, O.ViewCreator>;
  /** Observed by name only [PL §6.4]. */
  ribbonItems: unknown[];
  /** Observed by name only [PL §6.4]. */
  mobileFileInfo: unknown;
  /** Observed by name only [PL §6.4]. */
  hasStatusBarItem: boolean;
  /** Observed by name only [PL §6.4]. */
  statusBarEl: HTMLElement | null;
  /** Observed by name only [PL §6.4]. */
  settingTab: O.SettingTab | null;
  /** Loads `instance` and marks the wrapper enabled; the argument is observed by arity only [PL §6.4]. */
  enable(userInitiated: unknown): Promise<void> | void;
  /** Unloads `instance`; argument observed by arity only [PL §6.4]. */
  disable(userInitiated: unknown): Promise<void> | void;
  /** Reads `<configDir>/<id>.json` [PL §6.4]. */
  loadData(): Promise<unknown>;
  /** Writes `<configDir>/<id>.json` [PL §6.4]. */
  saveData(data: unknown): Promise<void>;
  /** Removes `<configDir>/<id>.json` [PL §6.4]. */
  deleteData(): Promise<void>;
  /** Observed by name and arity only; HakDoc core plugins use the public `Plugin` API instead [PL §6.4]. */
  registerViewType(a: unknown, b: unknown): unknown;
  /** Observed by name and arity only [PL §6.4]. */
  registerGlobalCommand(a: unknown): unknown;
  /** Observed by name and arity only [PL §6.4]. */
  registerRibbonItem(a: unknown, b: unknown, c: unknown): unknown;
  /** Observed by name and arity only [PL §6.4]. */
  registerStatusBarItem(): unknown;
  /** Observed by name and arity only [PL §6.4]. */
  addSettingTab(a: unknown): unknown;
}

/** `app.internalPlugins` [PL §6.4, VF §1.3]. */
export interface InternalPluginManager extends O.Events {
  /** Single event `change`; argument not observed [PL §6.4]. */
  on: EventsOn<{ change: unknown[] }>;
  /** Back-reference [PL §6.4]. */
  app: AppInternal;
  /** Core id → wrapper, for every registered definition [PL §6.4]. */
  plugins: Record<string, InternalPluginWrapper>;
  /** Core id → boolean, mirrors `core-plugins.json`; values of ids HakDoc does not implement are carried over unchanged [PL §6.4]. */
  config: Record<string, boolean>;
  /** About 500 ms after an enable or disable [PL §6.4, VF §1.1]. */
  requestSaveConfig: O.Debouncer<[], void>;
  /** Wrapper or `null`. Calendar, Kanban, Copilot [PL §6.4]. */
  getPluginById(id: string): InternalPluginWrapper | null;
  /** The **instance**, not the wrapper; `null` when disabled or unknown. Templater [PL §6.4]. */
  getEnabledPluginById(id: string): InternalPluginInstance | null;
  /** Wrappers of the enabled plugins [PL §6.4]. */
  getEnabledPlugins(): InternalPluginWrapper[];
  /** Writes `core-plugins.json` as an id → boolean map [PL §6.4, VF §1.3]. */
  saveConfig(): Promise<void>;
  /** Vault `raw` listener: re-reads `<configDir>/<core id>.json` of an enabled plugin when it changed elsewhere [VF §1.1]. */
  onRaw(path: string): void;
}

/** Boot-phase calls `App` makes on the internal-plugin manager, in phase order. */
export interface InternalPluginManagerBoot {
  /**
   * Phase 4, once per definition (observed name, arity 1). Calls `definition.create(app, manifest)`,
   * assigns `id`, `name`, `description`, `defaultOn`, `plugin` (the wrapper) and `options = {}` onto
   * the instance, wraps it and stores the wrapper in `plugins[definition.id]`; nothing is enabled yet,
   * so a disabled plugin still answers `instance.options` with `{}` [PL §6.4].
   */
  loadPlugin(definition: InternalPluginDefinition): InternalPluginWrapper;
  /**
   * Phase 4 (observed name, arity 0). Reads `core-plugins.json` into `config` (a missing id is enabled
   * iff `defaultOn`), then enables each configured plugin in registration order, awaiting each `onload`.
   * Enabling replaces `instance.options` with the parsed `<configDir>/<id>.json` (`{}` when the file is
   * missing) **before** `onload` runs; the manager does this, not the core plugin [PL §6.4].
   */
  enable(): Promise<void>;
}

/** `new InternalPluginManager(app)`. May read `app.vault` (subscribes `onRaw` to `raw`). */
export type InternalPluginManagerConstructor = new (app: AppInternal) => InternalPluginManager & InternalPluginManagerBoot;

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

/** `SettingTab` beyond the typings [PL §6.3]. */
export interface SettingTabInternal extends O.SettingTab {
  /** `app.setting` [PL §6.3]. */
  setting: SettingModal;
  /** `null` until `app.setting.addSettingTab` creates `div.vertical-tab-nav-item.tappable[data-setting-id]` [PL §6.3]. */
  navEl: HTMLElement | null;
  /** Manifest id for a plugin tab; one of the built-in tab ids otherwise [PL §6.3]. */
  id: string;
  /** Manifest name for a plugin tab; sidebar order is by it [PL §6.3]. */
  name: string;
  /** Observed by name only [PL §6.3]. */
  renderedItems: unknown[];
  /** Runs the declarative renderer when `settingItems` is non-empty, `display()` otherwise [PL §6.3]. */
  renderTab(): void;
  /** `{value, onChange}` for a declarative control [PL §6.3]. */
  getControlBinding(key: string): { value: unknown; onChange: (value: unknown) => unknown };
  /** Observed by name only [PL §6.3]. */
  getElementForDefinition(definition: unknown): HTMLElement | null;
  /** Observed by name only [PL §6.3]. */
  getDefinitionForElement(el: HTMLElement): unknown;
}

/** `PluginSettingTab` beyond the typings [PL §6.3]. */
export interface PluginSettingTabInternal extends SettingTabInternal {
  /** Second constructor argument; `getControlValue` reads `plugin.settings[key]` [PL §6.3]. */
  plugin: O.Plugin;
}

/** Built-in tab ids of the observed app [PL §6.3]. */
export type BuiltinSettingTabId =
  | 'about'
  | 'appearance'
  | 'interface'
  | 'editor'
  | 'file'
  | 'hotkeys'
  | 'keychain'
  | 'plugins'
  | 'community-plugins';

/** `app.setting`: the settings modal; exists from start-up and is reused [PL §6.3, DC §7.4]. */
export interface SettingModal extends O.Modal {
  /** Whether the modal is shown [PL §6.3]. */
  isOpen: boolean;
  /** Open tab or `null` [PL §6.3]. */
  activeTab: O.SettingTab | null;
  /** Kept across `close()` [PL §6.3]. */
  lastTabId: string;
  /** Built-in tabs. A tab that merely extends `SettingTab` lands here [PL §6.3]. */
  settingTabs: O.SettingTab[];
  /** Core-plugin **and** community-plugin tabs, in insertion order [PL §6.3]. */
  pluginTabs: O.SettingTab[];
  /** `div.modal.mod-settings.mod-sidebar-layout` [PL §6.3]. */
  modalEl: HTMLElement;
  /** Sidebar section of the built-in tabs [PL §6.3, DC §7.4]. */
  tabContainer: HTMLElement;
  /** Sidebar section of core-plugin tabs [PL §6.3]. */
  corePluginTabContainer: HTMLElement;
  /** Sidebar section of community-plugin tabs, sorted by name [PL §6.3]. */
  communityPluginTabContainer: HTMLElement;
  /** `div.vertical-tab-header` [PL §6.3, DC §7.4]. */
  tabHeadersEl: HTMLElement;
  /** Where the active tab's `containerEl` is appended [PL §6.3]. */
  tabContentContainer: HTMLElement;
  /** Outside the phone layout re-opens the tab with `lastTabId`, or the first built-in tab [PL §6.3]. */
  open(): void;
  /** Calls the active tab's `hide()` (errors logged), sets `activeTab = null`, keeps `lastTabId`. Copilot calls it [PL §6.3]. */
  close(): void;
  /** Looks in `settingTabs` then `pluginTabs`; opens and returns the tab, or returns `null` [PL §6.3]. */
  openTabById(id: string): O.SettingTab | null;
  /** Hides the previous tab, marks `navEl`, appends `containerEl`, calls `renderTab()` [PL §6.3]. */
  openTab(tab: O.SettingTab): void;
  /** Creates `navEl` if missing, calls **`tab.update()`**, indexes, pushes into `pluginTabs` or `settingTabs` [PL §6.3]. LOAD PATH (`Plugin.addSettingTab`: all eight plugins). */
  addSettingTab(tab: O.SettingTab): void;
  /** Removes it from both arrays and the search index; closes it if active [PL §6.3]. */
  removeSettingTab(tab: O.SettingTab): void;
  /** Called by `SettingTab.update()` [PL §6.3]. */
  refreshSearch(): void;
  /** Called by `SettingTab.update()` with the tab [PL §6.3]. */
  refreshCurrentPage(tab: O.SettingTab): void;
}

/** `new SettingModal(app)`. Builds its DOM detached; opens nothing. */
export type SettingModalConstructor = new (app: AppInternal) => SettingModal;

// ---------------------------------------------------------------------------------------------
// Custom CSS
// ---------------------------------------------------------------------------------------------

/** `app.customCss`: a `Component` [PL §6.5, VF §1.10, DC §2.2]. */
export interface CustomCss extends ComponentInternal {
  /**
   * The theme `<style type="text/css">`, empty when no theme. It is in `document.head` from
   * construction because every plugin stylesheet is inserted right before it [PL §4.5]. LOAD PATH
   * (`Plugin.loadCSS` after every `onload`).
   */
  styleEl: HTMLStyleElement;
  /** One `<style>` per enabled snippet, after `styleEl`, in alphabetical snippet-name order [PL §6.5]. */
  extraStyleEls: HTMLStyleElement[];
  /** Active theme name, `''` for the default [PL §6.5]. */
  theme: string;
  /** Name → manifest [PL §6.5]. */
  themes: Record<string, { name: string; version?: string; minAppVersion?: string; author?: string; authorUrl?: string; fundingUrl?: string }>;
  /** Legacy single-file themes; observed by name only [PL §6.5]. */
  oldThemes: string[];
  /** Snippet names without `.css` [PL §6.5]. */
  snippets: string[];
  /** Mirrors `enabledCssSnippets` [PL §6.5, VF §1.10]. */
  enabledSnippets: Set<string>;
  /** Set by `globallyDisable` while the trust question is open [PL §2.4]. */
  disabled: boolean;
  /** Path → stylesheet text [PL §6.5]. */
  csscache: Map<string, string>;
  /** Observed by name only [PL §6.5]. */
  updates: unknown;
  /** Stores `cssTheme` and loads it [PL §6.5]. */
  setTheme(name: string): void;
  /** Snippet name and flag [PL §6.5]. */
  setCssEnabledStatus(snippet: string, enabled: boolean): void;
  /** Fills `styleEl` with the theme text; argument observed by arity only [PL §6.5]. */
  loadTheme(name: unknown): Promise<void>;
  /** Rebuilds `extraStyleEls` [PL §6.5]. */
  loadSnippets(): Promise<void>;
  /** Scans the themes folder; argument observed by arity only [PL §6.5]. */
  readThemes(a: unknown): Promise<void>;
  /** Scans the snippets folder; argument observed by arity only [PL §6.5]. */
  readSnippets(a: unknown): Promise<void>;
  /** Re-reads the active theme (hot reload) [PL §6.5, VF §1.10]. */
  reloadTheme(): Promise<void>;
  /** `body` has `theme-dark` [PL §6.5, GD §12.2]. */
  isDarkMode(): boolean;
  /** `<configDir>/themes` [PL §6.5]. */
  getThemeFolder(): string;
  /** `<configDir>/snippets` [PL §6.5]. */
  getSnippetsFolder(): string;
  /** `<configDir>/themes/<name>/theme.css` [PL §6.5]. */
  getThemePath(name: string): string;
  /** `<configDir>/snippets/<name>.css` [PL §6.5]. */
  getSnippetPath(name: string): string;
  /** Asks the server-side installer; arguments observed by arity only [PL §6.5, VF §5.5]. */
  installTheme(a: unknown, b: unknown): Promise<void>;
  /** Deletes the theme folder [PL §6.5]. */
  removeTheme(name: string): Promise<void>;
  /** Whether `themes` has the name [PL §6.5]. */
  isThemeInstalled(name: string): boolean;
  /** Observed by name only [PL §6.5]. */
  checkForUpdates(): Promise<void>;
  /** Switches all custom CSS off while the trust question is open [PL §2.4, §6.5]. */
  globallyDisable(): void;
  /** Switches custom CSS back on [PL §2.4, §6.5]. */
  globallyEnable(): void;
  /** No-op in a browser [PL §6.5]. */
  setTranslucency(enabled: boolean): void;
}

/**
 * `new CustomCss(app)`. Creates `styleEl` and inserts it into `document.head`. `App` then calls the
 * `Component` method `load()` in phase 3 without awaiting it: `onload` reads themes and snippets,
 * fills the style elements with the original text, and triggers workspace `css-change` when done.
 */
export type CustomCssConstructor = new (app: AppInternal) => CustomCss;

// ---------------------------------------------------------------------------------------------
// CLI registry, secret storage, App's own members
// ---------------------------------------------------------------------------------------------

/** Entry of `app.cli.handlers`; `flags` is stored as `undefined` when `null` was passed [PL §6.9]. */
export interface CliHandlerEntry {
  /** The registered function [PL §6.9]. */
  handler: O.CliHandler;
  /** Prefixed `[<plugin name>]: ` by `Plugin.registerCliHandler` [PL §5.3]. */
  description: string;
  /** `undefined` when `null` was passed [PL §6.9]. */
  flags: O.CliFlags | undefined;
}

/** `app.cli` [PL §5.3, §6.9]. LOAD PATH (Templater's `onload` calls `Plugin.registerCliHandler` unconditionally). */
export interface AppCli {
  /** Command id → entry [PL §6.9]. */
  handlers: Map<string, CliHandlerEntry>;
  /** Throws `Command "<cmd>" is already registered as a handler.` on a duplicate id [PL §6.9]. LOAD PATH (`Plugin.registerCliHandler`: Templater). */
  registerHandler(cmd: string, description: string, flags: O.CliFlags | null, handler: O.CliHandler): void;
  /** Deletes the entry when no handler is given or the stored handler is the same function [PL §6.9]. */
  unregisterHandler(cmd: string, handler?: O.CliHandler): void;
  /** Installs `window.handleCli`; dispatching is optional in HakDoc [PL §6.9]. */
  init(): void;
}

/** `new AppCli(app)`. Stores `app` only. */
export type AppCliConstructor = new (app: AppInternal) => AppCli;

/** Boot-phase calls `App` makes on secret storage. */
export interface SecretStorageBoot {
  /** Phase 3, before built-ins register. Fetches the stored secrets so the synchronous public getters can answer [PL §4.1 step 5, ARCH decisions]. */
  load(): Promise<void>;
}

/** `new SecretStorage(app)`. May read `app.api`. */
export type SecretStorageConstructor = new (app: AppInternal) => O.SecretStorage & SecretStorageBoot;

/** `app.dom`: the root containers `App` creates [PL §6.9, GD §12.3, DC §3]. */
export interface AppDom {
  /** `div.app-container`, child of `body`; carries `no-transition` during boot [PL §6.9]. */
  appContainerEl: HTMLElement;
  /** `div.horizontal-main-container`, first child of `appContainerEl` [PL §6.9]. */
  horizontalMainContainerEl: HTMLElement;
  /** `div.workspace`, child of `horizontalMainContainerEl`; handed to the workspace as its `containerEl` [PL §6.9]. */
  workspaceEl: HTMLElement;
  /** `div.status-bar`, sibling of `horizontalMainContainerEl`; handed to the status bar [PL §6.9]. */
  statusBarEl: HTMLElement;
}

/** Members `App` itself provides beyond the typings [PL §6.9]. The managers are composed in ../internal. */
export interface AppOwnMembers {
  /** Stable per-vault id, identical on every client; prefixes localStorage keys and IndexedDB names. Dataview reads it [PL §6.9, VF §1.11]. */
  appId: string;
  /** Copied from `Platform.isMobile` at construction: always `true` in HakDoc. Dataview and Calendar read it [PL §6.9, §7.4]. */
  isMobile: boolean;
  /** Observed by name only [PL §6.9]. */
  title: string;
  /** The root containers [PL §6.9, GD §12.3]. */
  dom: AppDom;
  /** Observed by name only; HakDoc has no share target [PL §6.9]. */
  shareReceiver: unknown;
  /** Observed by name only [PL §6.9]. */
  nextFrameEvents: unknown[];
  /** Observed by name only [PL §6.9]. */
  nextFrameTimer: number | null;
  /** No-op in HakDoc: the profile is fixed [PL §6.9, §7.4]. */
  emulateMobile(enabled: boolean): void;
  /** `'obsidian'` (dark) or `'moonstone'` (light), from the body class [GD §12.2]. */
  getTheme(): 'obsidian' | 'moonstone';
  /** Sets config `theme` and updates the body class [PL §6.9, GD §12.2]. */
  changeTheme(theme: string): void;
  /** Config `accentColor` or the default [PL §6.9]. */
  getAccentColor(): string;
  /** Sets config `accentColor` and the `--accent-*` properties [PL §6.9, GD §12.2]. */
  setAccentColor(color: string): void;
  /** Observed by name only [PL §6.9]. */
  openHelp(): void;
  /** Templater calls it with a vault path; HakDoc opens the file's URL in a new tab at best [PS §4.5]. */
  openWithDefaultApp(path: string): void;
  /** No-op in a browser [PL §6.9]. */
  showInFolder(path: string): void;
  /** `obsidian://open?vault=…&file=…` for a file [VF §5.7]. */
  getObsidianUrl(file: O.TFile): string;
  /** Runs the callback on the next animation frame [PL §6.9]. */
  nextFrame(callback: () => unknown): void;
  /** Config `vimMode`; the editor adds its Vim extension when `true` [PL §6.9, ED §4.2]. */
  isVimEnabled(): boolean;
  /** Per-device value in localStorage `<appId>-base-font-size`, 10..30 [VF §1.11]. */
  getBaseFontSize(): number;
  /** Stores the per-device size and sets `--font-text-size` [PL §6.9, GD §12.2]. */
  setBaseFontSize(size: number): void;
}

/** What `boot.ts` hands to `new App(options, parts)` [ARCH start-up 2-3]. */
export interface AppOptions {
  /** Becomes `app.api` [ARCH start-up 2]. */
  api: ServerApi;
  /** Already started, so no change is missed between the tree fetch and `vault.populate` [ARCH start-up 2-3]. */
  events: ServerEvents;
  /** Minted once per vault by the server [ARCH start-up 2-3]. */
  appId: string;
  /** `vault.getName()` [ARCH start-up 2-3]. */
  vaultName: string;
  /** In flight since phase 2; awaited in phase 6 [ARCH start-up 2-3]. */
  tree: Promise<TreeEntry[]>;
  /**
   * In flight since phase 2: `<configDir>/` `app.json`, `appearance.json`, `core-plugins.json`,
   * `community-plugins.json`, `hotkeys.json`, `types.json` and the layout file. A path that is absent
   * from the result is simply read on demand [ARCH start-up 2-3].
   */
  configFiles: Promise<PrefetchedFiles>;
  /** Where `div.app-container` is attached: `document.body` [ARCH start-up 2-3]. */
  containerEl: HTMLElement;
  /** Called at the start of each boot phase, for the splash; `detail` is free text [ARCH start-up]. */
  onProgress?: (phase: BootPhase, detail?: string) => void;
}

/** The moments `App.boot()` reports to `AppOptions.onProgress`, in order [ARCH start-up]. */
export type BootPhase = 'config' | 'core-plugins' | 'plugins' | 'vault' | 'metadata' | 'layout' | 'ready';

/** The one call `boot.ts` makes after publishing `window.app`. */
export interface AppBoot {
  /**
   * Runs phases 3 to 8 of the start-up sequence in the order written down in design/seams.md.
   * Resolves after `workspace.markLayoutReady()`; it does not wait for the metadata index [ARCH start-up].
   */
  boot(): Promise<void>;
}

/**
 * plugin/'s built-in registrar (see `BuiltinRegistrar` in ../internal): the `app:*` commands, the
 * built-in setting tabs, and the protocol actions `show-plugin` and `show-theme` [VF §5.7].
 */
export type PluginBuiltins = (app: AppInternal) => void;
