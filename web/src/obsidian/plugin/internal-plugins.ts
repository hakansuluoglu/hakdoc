import type * as O from 'obsidian';
import { apiVersion } from '../base/api-version';
import { Component } from '../base/component';
import { Events } from '../base/events';
import { debounce } from '../base/util';
import type * as I from '../internal';
import { isOwnDataStamp } from './plugin';

// Ids of the pre-map `core-plugins.json`, which was an array of the enabled ones (vault-format §1.3).
const LEGACY_ARRAY_IDS = [
  'file-explorer', 'global-search', 'switcher', 'graph', 'backlink', 'canvas', 'outgoing-link', 'tag-pane',
  'page-preview', 'daily-notes', 'templates', 'note-composer', 'command-palette', 'slash-command', 'editor-status',
  'starred', 'markdown-importer', 'zk-prefixer', 'random-note', 'outline', 'word-count', 'slides', 'audio-recorder',
  'workspaces', 'file-recovery', 'publish', 'sync',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * `app.internalPlugins.plugins[id]`: the wrapper around one core plugin (plugin-loader §6.4).
 * In HakDoc a core plugin is an ordinary `Plugin` subclass (`instance`); the wrapper switches it on
 * and off and owns its data file `<configDir>/<id>.json`.
 */
export class InternalPluginWrapper extends Component implements I.InternalPluginWrapper {
  instance: I.InternalPluginInstance;
  enabled: boolean;
  manager: InternalPluginManager;
  app: I.AppInternal;
  commands: unknown[];
  views: Record<string, O.ViewCreator>;
  ribbonItems: unknown[];
  mobileFileInfo: unknown;
  hasStatusBarItem: boolean;
  statusBarEl: HTMLElement | null;
  settingTab: O.SettingTab | null;
  /** Text of the data file as this tab last read or wrote it; tells an own write from a foreign one. */
  _lastDataText: string | null;

  constructor(app: I.AppInternal, manager: InternalPluginManager, instance: I.InternalPluginInstance) {
    super();
    this.app = app;
    this.manager = manager;
    this.instance = instance;
    this.enabled = false;
    this.commands = [];
    this.views = {};
    this.ribbonItems = [];
    this.mobileFileInfo = null;
    this.hasStatusBarItem = false;
    this.statusBarEl = null;
    this.settingTab = null;
    this._lastDataText = null;
  }

  /** Loads `instance`: its options are read first, so `onload` already sees them. */
  async enable(_userInitiated?: unknown): Promise<void> {
    if (this.enabled) return;
    const data = await this.loadData();
    this.instance.options = isRecord(data) ? data : {};
    this.enabled = true;
    this.load();
    try {
      await this.instance.load();
    } catch (error) {
      // One broken core feature must not stop the start-up: roll it back and carry on without it.
      console.error(`Core plugin failure: ${this.instance.id}`, error);
      try {
        this.instance.unload();
      } catch (unloadError) {
        console.error(unloadError);
      }
      this.enabled = false;
      this.unload();
    }
  }

  disable(userInitiated?: unknown): void {
    if (!this.enabled) return;
    (this.instance as I.InternalPluginInstance & { _userDisabled?: boolean })._userDisabled = userInitiated !== false;
    try {
      this.instance.unload();
    } catch (error) {
      console.error(error);
    }
    this.enabled = false;
    this.unload();
  }

  async loadData(): Promise<unknown> {
    const data = await this.app.vault.readConfigJson(this.instance.id);
    this._lastDataText = data === null ? null : JSON.stringify(data);
    return data;
  }

  async saveData(data: unknown): Promise<void> {
    this._lastDataText = JSON.stringify(data);
    await this.app.vault.writeConfigJson(this.instance.id, data);
  }

  async deleteData(): Promise<void> {
    this._lastDataText = null;
    await this.app.vault.deleteConfigJson(this.instance.id);
  }

  // The reference's own registration surface. HakDoc core plugins use the public `Plugin` API on
  // `instance`; these forward to it so code written against the observed names still works.

  registerViewType(type: unknown, creator: unknown): void {
    this.views[String(type)] = creator as O.ViewCreator;
    this.instance.registerView(String(type), creator as O.ViewCreator);
  }

  registerGlobalCommand(command: unknown): void {
    this.commands.push(command);
    this.app.commands.addCommand(command as O.Command);
    this.instance.register(() => this.app.commands.removeCommand((command as O.Command).id));
  }

  registerRibbonItem(title: unknown, icon: unknown, callback: unknown): HTMLElement {
    this.ribbonItems.push({ title, icon, callback });
    return this.instance.addRibbonIcon(String(icon), String(title), callback as (evt: MouseEvent) => unknown);
  }

  registerStatusBarItem(): HTMLElement {
    this.hasStatusBarItem = true;
    this.statusBarEl = this.instance.addStatusBarItem();
    return this.statusBarEl;
  }

  addSettingTab(tab: unknown): void {
    this.settingTab = tab as O.SettingTab;
    this.instance.addSettingTab(tab as O.PluginSettingTab);
  }
}

/** `app.internalPlugins` (plugin-loader §6.4, vault-format §1.3). */
export class InternalPluginManager extends Events implements I.InternalPluginManager, I.InternalPluginManagerBoot {
  app: I.AppInternal;
  plugins: Record<string, InternalPluginWrapper>;
  config: Record<string, boolean>;
  requestSaveConfig: O.Debouncer<[], void>;
  /** Text of `core-plugins.json` as last read or written here. */
  _lastConfigText: string;
  /** Re-reads data files and the enabled map after they changed on the server. */
  _pendingPaths: Set<string>;
  requestExternalReload: O.Debouncer<[], void>;

  constructor(app: I.AppInternal) {
    super();
    this.app = app;
    this.plugins = {};
    this.config = {};
    this._lastConfigText = '';
    this._pendingPaths = new Set();
    this.requestSaveConfig = debounce(() => void this.saveConfig().catch((error: unknown) => console.error(error)), 500, true);
    this.requestExternalReload = debounce(() => void this.reloadExternal(), 500, false);
    app.vault.on('raw', (path: string) => this.onRaw(path));
  }

  loadPlugin(definition: I.InternalPluginDefinition): InternalPluginWrapper {
    const manifest: O.PluginManifest = {
      id: definition.id,
      name: definition.name,
      description: definition.description ?? '',
      author: '',
      version: apiVersion,
      minAppVersion: apiVersion,
    };
    const instance = definition.create(this.app, manifest) as I.InternalPluginInstance;
    const wrapper = new InternalPluginWrapper(this.app, this, instance);
    // The observed instance fields; one owner (this manager) writes them.
    instance.id = definition.id;
    instance.name = definition.name;
    instance.description = definition.description ?? '';
    instance.defaultOn = definition.defaultOn;
    instance.plugin = wrapper;
    instance.options = {};
    this.plugins[definition.id] = wrapper;
    return wrapper;
  }

  async enable(): Promise<void> {
    let stored: unknown = null;
    try {
      stored = await this.app.vault.readConfigJson('core-plugins');
    } catch (error) {
      console.error('Failed to read core-plugins.json', error);
    }
    let rewrite = false;
    if (Array.isArray(stored)) {
      // Legacy format: the array lists the enabled ids of a fixed set.
      const enabled = new Set(stored.filter((id): id is string => typeof id === 'string'));
      this.config = {};
      for (const id of LEGACY_ARRAY_IDS) this.config[id] = enabled.has(id);
      rewrite = true;
    } else if (isRecord(stored)) {
      // Values of ids this build does not implement are carried over untouched.
      this.config = {};
      for (const [id, value] of Object.entries(stored)) this.config[id] = !!value;
    } else {
      this.config = {};
      rewrite = stored !== null;
    }
    for (const [id, wrapper] of Object.entries(this.plugins)) {
      if (!Object.prototype.hasOwnProperty.call(this.config, id)) {
        this.config[id] = wrapper.instance.defaultOn;
        rewrite = true;
      }
    }
    this._lastConfigText = JSON.stringify(this.config);
    // Registration order, each `onload` awaited before the next.
    for (const [id, wrapper] of Object.entries(this.plugins)) {
      if (this.config[id]) await wrapper.enable(false);
    }
    if (rewrite) this.requestSaveConfig();
  }

  getPluginById(id: string): InternalPluginWrapper | null {
    return Object.prototype.hasOwnProperty.call(this.plugins, id) ? (this.plugins[id] as InternalPluginWrapper) : null;
  }

  getEnabledPluginById(id: string): I.InternalPluginInstance | null {
    const wrapper = this.getPluginById(id);
    return wrapper && wrapper.enabled ? wrapper.instance : null;
  }

  getEnabledPlugins(): InternalPluginWrapper[] {
    return Object.values(this.plugins).filter((wrapper) => wrapper.enabled);
  }

  /** HakDoc's own: switches one core plugin and records the choice (what the settings toggle calls). */
  async setPluginEnabled(id: string, enabled: boolean): Promise<void> {
    const wrapper = this.getPluginById(id);
    if (!wrapper) return;
    if (enabled) await wrapper.enable(true);
    else wrapper.disable(true);
    this.config[id] = wrapper.enabled;
    this.requestSaveConfig();
    this.trigger('change', wrapper);
  }

  async saveConfig(): Promise<void> {
    this._lastConfigText = JSON.stringify(this.config);
    await this.app.vault.writeConfigJson('core-plugins', this.config);
  }

  onRaw(path: string): void {
    const prefix = `${this.app.vault.configDir}/`;
    if (!path.startsWith(prefix) || !path.endsWith('.json')) return;
    const name = path.slice(prefix.length, -'.json'.length);
    if (name.includes('/')) return;
    if (name !== 'core-plugins' && !this.getEnabledPluginById(name)) return;
    this._pendingPaths.add(name);
    this.requestExternalReload();
  }

  private async reloadExternal(): Promise<void> {
    const names = Array.from(this._pendingPaths);
    this._pendingPaths.clear();
    for (const name of names) {
      try {
        if (name === 'core-plugins') await this.reloadConfig();
        else await this.reloadPluginData(name);
      } catch (error) {
        console.error(`Failed to re-read ${name}.json`, error);
      }
    }
  }

  private async reloadConfig(): Promise<void> {
    const stored = await this.app.vault.readConfigJson('core-plugins');
    if (!isRecord(stored)) return;
    const next: Record<string, boolean> = {};
    for (const [id, value] of Object.entries(stored)) next[id] = !!value;
    // An echo of this tab's own save.
    if (JSON.stringify(next) === this._lastConfigText) return;
    this._lastConfigText = JSON.stringify(next);
    this.config = next;
    for (const [id, wrapper] of Object.entries(this.plugins)) {
      const wanted = Object.prototype.hasOwnProperty.call(next, id) ? !!next[id] : wrapper.instance.defaultOn;
      if (wanted === wrapper.enabled) continue;
      if (wanted) await wrapper.enable(false);
      else wrapper.disable(false);
      this.trigger('change', wrapper);
    }
  }

  private async reloadPluginData(id: string): Promise<void> {
    const wrapper = this.getPluginById(id);
    if (!wrapper || !wrapper.enabled) return;
    // `Plugin.saveData` stamps the file with times it remembers. A file carrying one of them is this
    // tab's own save, even when its text differs from `options` by now: the user changed another
    // setting while the echo was on its way, and adopting the file would undo that change. Any other
    // time is a foreign write, however old: another device stamps with a clock that may run behind.
    const lastOwnSave = (wrapper.instance as { _lastDataModifiedTime?: number })._lastDataModifiedTime ?? 0;
    if (lastOwnSave > 0) {
      const stat = await this.app.vault.adapter.stat(this.app.vault.getConfigFile(id)).catch(() => null);
      if (stat && isOwnDataStamp(wrapper.instance, stat.mtime)) return;
    }
    const data = await this.app.vault.readConfigJson(id);
    const text = data === null ? null : JSON.stringify(data);
    // The plugin's own `saveData` goes through the adapter directly; its echo carries the same content
    // the instance already holds in `options` when the plugin keeps the two in step.
    if (text === wrapper._lastDataText || text === JSON.stringify(wrapper.instance.options)) return;
    wrapper._lastDataText = text;
    wrapper.instance.options = isRecord(data) ? data : {};
    const instance = wrapper.instance as I.InternalPluginInstance & { onExternalSettingsChange?: () => unknown };
    await instance.onExternalSettingsChange?.();
    this.trigger('change', wrapper);
  }
}
