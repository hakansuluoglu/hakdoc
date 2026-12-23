import type * as O from 'obsidian';
import { apiVersion } from '../base/api-version';
import { Events } from '../base/events';
import { debounce } from '../base/util';
import type * as I from '../internal';
import { Notice } from '../ui/notice';
import { createPluginRequire } from './module-registry';
import { Plugin } from './plugin';
import { evaluatePlugin, isValidManifest } from './plugin-loader';
import {
  compareVersions,
  downloadPluginRelease,
  fetchDeprecations,
  fetchHeadManifest,
  fetchPluginList,
  NO_SOURCEMAP_MARKER,
  resolveVersion,
  stripSourceMap,
  type PluginRelease,
} from './registry';
import { t } from './strings';
import { TrustModal } from './trust-modal';

const SLOW_PLUGIN_MS = 3000;
const DEPRECATION_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
const UPDATE_CHECK_INTERVAL_MS = 3 * 24 * 60 * 60 * 1000;

/** Versions the reference refuses to enable whatever the deprecation list says (plugin-loader §2.5). */
const HARD_BLOCKS: Array<{ id: string; blocked: (version: string) => boolean }> = [
  { id: 'cmdr', blocked: (version) => compareVersions(version, '0.5.4') < 0 },
  { id: 'obsidian-image-toolkit', blocked: (version) => compareVersions(version, '1.4.3') < 0 },
  { id: 'settings-search', blocked: () => true },
  { id: 'better-pdf-plugin', blocked: (version) => version === '1.4.0' },
];

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT';
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** Shows a notice; a broken notice layer must never turn a plugin problem into a boot problem. */
function notify(message: string, duration?: number): void {
  try {
    new Notice(message, duration);
  } catch (error) {
    console.error(error);
  }
}

type PluginClass = new (app: O.App, manifest: O.PluginManifest) => unknown;

/** `app.plugins`: discovery, loading and unloading of community plugins (plugin-loader §2, §4, §6.1). */
export class PluginManager extends Events implements I.PluginManager, I.PluginManagerBoot {
  app: I.AppInternal;
  manifests: Record<string, I.PluginManifestInternal>;
  plugins: Record<string, O.Plugin>;
  enabledPlugins: Set<string>;
  updates: Record<string, I.PluginUpdate>;
  loadingPluginId: string | null;
  requestSaveConfig: O.Debouncer<[], void>;
  didChange: O.Debouncer<[], void>;
  autoCheckForUpdates: boolean;
  lastUpdateCheck: number;
  /**
   * HakDoc's own: id -> why the plugin is not running although it is enabled (a failed `onload`, a
   * desktop-only manifest, a blocked version). The settings screen shows it.
   */
  loadErrors: Record<string, string>;
  /** Plugin id -> versions the registry marks as broken; empty until `checkForDeprecations` ran. */
  deprecations: Record<string, string[]>;
  /** Loads in flight, by id. */
  loadingPlugins: Map<string, Promise<O.Plugin>>;

  constructor(app: I.AppInternal) {
    super();
    this.app = app;
    this.manifests = {};
    this.plugins = {};
    this.enabledPlugins = new Set();
    this.updates = {};
    this.loadingPluginId = null;
    this.requestSaveConfig = debounce(() => void this.saveConfig().catch((error: unknown) => console.error(error)), 1000, false);
    this.didChange = debounce(() => this.trigger('changed'), 0, false);
    this.autoCheckForUpdates = app.loadLocalStorage('plugin-automatically-check-for-updates') === true;
    this.lastUpdateCheck = Number(app.loadLocalStorage('last-plugin-update-check')) || 0;
    this.loadErrors = {};
    this.deprecations = {};
    this.loadingPlugins = new Map();
    app.vault.on('raw', (path: string) => this.onRaw(path));
  }

  // --- restricted mode -------------------------------------------------------------------------

  /** Per device and outside the vault; not namespaced like other keys (vault-format §1.11). */
  private restrictedModeKey(): string {
    return `enable-plugin-${this.app.appId}`;
  }

  isEnabled(): boolean {
    return localStorage.getItem(this.restrictedModeKey()) === 'true';
  }

  async setEnable(enabled: boolean): Promise<void> {
    localStorage.setItem(this.restrictedModeKey(), enabled ? 'true' : 'false');
    if (enabled) {
      // Not user-initiated per plugin: `onUserEnable` is not called.
      for (const id of Array.from(this.enabledPlugins)) await this.enablePlugin(id);
    } else {
      for (const id of Object.keys(this.plugins)) await this.disablePlugin(id);
    }
    this.didChange();
  }

  // --- discovery -------------------------------------------------------------------------------

  getPluginFolder(): string {
    return `${this.app.vault.configDir}/plugins`;
  }

  async readManifest(dir: string): Promise<I.PluginManifestInternal | null> {
    let text: string;
    try {
      text = await this.app.vault.adapter.read(`${dir}/manifest.json`);
    } catch (error) {
      if (!isMissing(error)) console.error(`Failed to read ${dir}/manifest.json`, error);
      return null;
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch (error) {
      console.error(`Failed to parse ${dir}/manifest.json`, error);
      return null;
    }
    if (!isValidManifest(data)) return null;
    const manifest = data as I.PluginManifestInternal;
    manifest.dir = dir;
    if (typeof manifest.author !== 'string' || manifest.author.toLowerCase() === 'obsidian') manifest.author = '';
    return manifest;
  }

  async loadManifest(dir: string): Promise<void> {
    const manifest = await this.readManifest(dir);
    if (manifest) this.adoptManifest(manifest);
  }

  /** Two folders may declare one id: the folder named like the id wins, otherwise the first one stays. */
  private adoptManifest(manifest: I.PluginManifestInternal): void {
    const existing = this.manifests[manifest.id];
    if (existing && existing.dir !== manifest.dir && baseName(manifest.dir) !== manifest.id) return;
    this.manifests[manifest.id] = manifest;
  }

  async loadManifests(): Promise<void> {
    let folders: string[];
    try {
      folders = (await this.app.vault.adapter.list(this.getPluginFolder())).folders;
    } catch (error) {
      if (!isMissing(error)) console.error('Failed to list the plugin folder', error);
      folders = [];
    }
    const found = await Promise.all(folders.map((folder) => this.readManifest(folder)));
    const previous = this.manifests;
    this.manifests = {};
    for (const manifest of found) {
      if (!manifest) continue;
      // A running plugin keeps the manifest object it was constructed with.
      const running = previous[manifest.id];
      if (running && running.dir === manifest.dir && this.plugins[manifest.id]) this.adoptManifest(Object.assign(running, manifest));
      else this.adoptManifest(manifest);
    }
  }

  getPlugin(id: string): O.Plugin | null {
    return Object.prototype.hasOwnProperty.call(this.plugins, id) ? (this.plugins[id] as O.Plugin) : null;
  }

  getPluginManifest(id: string): I.PluginManifestInternal | null {
    return Object.prototype.hasOwnProperty.call(this.manifests, id) ? (this.manifests[id] as I.PluginManifestInternal) : null;
  }

  // --- start-up --------------------------------------------------------------------------------

  async initialize(): Promise<void> {
    await this.loadManifests();
    let stored: unknown = null;
    try {
      stored = await this.app.vault.readConfigJson('community-plugins');
    } catch (error) {
      console.error('Failed to read community-plugins.json', error);
    }
    // Order of the file is the load order. The set records intent: ids stay in it when a plugin
    // fails or has no manifest, because plugins test it to detect each other.
    this.enabledPlugins = new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []);
    if (Object.keys(this.manifests).length === 0) return;

    const decision = localStorage.getItem(this.restrictedModeKey());
    if (decision === null) {
      // Undecided: nothing runs and custom CSS stays off until the user answered.
      this.app.customCss.globallyDisable();
      try {
        new TrustModal(this.app).open();
      } catch (error) {
        console.error(error);
        this.app.customCss.globallyEnable();
      }
      return;
    }
    if (decision !== 'true') return;

    for (const id of Array.from(this.enabledPlugins)) {
      const manifest = this.getPluginManifest(id);
      if (!manifest) continue;
      const slow = setTimeout(() => notify(t('plugin.slow', { name: manifest.name }), 10_000), SLOW_PLUGIN_MS);
      try {
        // Strictly one at a time: a plugin may rely on every earlier one being fully loaded.
        await this.enablePlugin(id);
      } finally {
        clearTimeout(slow);
      }
    }
    // Normalises the file.
    this.requestSaveConfig();
  }

  // --- load / unload ---------------------------------------------------------------------------

  /** Why a version may not run, or `null`. */
  private blockReason(manifest: I.PluginManifestInternal): string | null {
    const version = manifest.version ?? '';
    const listed = this.deprecations[manifest.id];
    const blocked = (Array.isArray(listed) && listed.includes(version)) || HARD_BLOCKS.some((block) => block.id === manifest.id && block.blocked(version));
    return blocked ? t('plugin.deprecated', { name: manifest.name, version }) : null;
  }

  isDeprecated(id: string): boolean {
    const manifest = this.getPluginManifest(id);
    return !!manifest && this.blockReason(manifest) !== null;
  }

  async enablePlugin(id: string, userInitiated: boolean = false): Promise<boolean> {
    const manifest = this.getPluginManifest(id);
    if (!manifest) return false;
    const blocked = this.blockReason(manifest);
    if (blocked) {
      this.loadErrors[id] = blocked;
      notify(blocked);
      return false;
    }
    if (manifest.isDesktopOnly) {
      // The reference refuses silently; HakDoc says why (plugin-loader §8).
      const reason = t('plugin.desktop-only', { name: manifest.name });
      this.loadErrors[id] = reason;
      if (userInitiated) notify(reason);
      this.didChange();
      return false;
    }
    try {
      this.loadingPluginId = id;
      await this.loadPlugin(id, userInitiated);
      this.loadingPluginId = null;
      this.didChange();
      return true;
    } catch (error) {
      this.loadingPluginId = null;
      this.loadErrors[id] = error instanceof Error ? error.message : String(error);
      notify(t('plugin.failed', { id }));
      console.error('Plugin failure: ' + id, error);
      this.didChange();
      return false;
    }
  }

  async loadPlugin(id: string, userInitiated: boolean = false): Promise<O.Plugin | null | undefined> {
    if (!this.isEnabled()) return undefined;
    const existing = this.getPlugin(id);
    if (existing) return existing;
    const manifest = this.getPluginManifest(id);
    if (!manifest) return null;
    // Two enables of one plugin in quick succession must not evaluate it twice.
    const pending = this.loadingPlugins.get(id);
    if (pending) return pending;
    const loading = this.loadPluginNow(id, manifest, userInitiated).finally(() => this.loadingPlugins.delete(id));
    this.loadingPlugins.set(id, loading);
    return loading;
  }

  private async loadPluginNow(id: string, manifest: I.PluginManifestInternal, userInitiated: boolean): Promise<O.Plugin> {

    // Read and evaluated again on every enable: a disable/enable cycle yields a new class and instance.
    const source = await this.app.vault.adapter.read(`${manifest.dir}/main.js`);
    const pluginClass = evaluatePlugin(id, source, createPluginRequire(id)) as PluginClass;
    const instance = new pluginClass(this.app, manifest);
    if (!(instance instanceof Plugin)) throw new Error(`Failed to load plugin ${id}`);

    // Before `onload`: the plugin finds itself, and every earlier plugin, in the table.
    this.plugins[id] = instance;
    try {
      await instance.load();
    } catch (error) {
      // Deviation from the reference, which keeps the half-loaded instance (plugin-loader §4.6, §8):
      // what the plugin registered before it failed is rolled back and the instance removed.
      try {
        instance.unload();
      } catch (unloadError) {
        console.error(unloadError);
      }
      if (this.plugins[id] === instance) delete this.plugins[id];
      throw error;
    }
    // Only after `onload` settled.
    await instance.loadCSS();
    delete this.loadErrors[id];
    if (userInitiated) instance.onUserEnable();
    return instance;
  }

  async unloadPlugin(id: string, userInitiated: boolean = false): Promise<void> {
    const instance = this.getPlugin(id) as (O.Plugin & { _userDisabled?: boolean }) | null;
    if (!instance) return;
    instance._userDisabled = userInitiated;
    try {
      instance.unload();
    } finally {
      delete this.plugins[id];
    }
  }

  async disablePlugin(id: string, userInitiated: boolean = false): Promise<void> {
    try {
      await this.unloadPlugin(id, userInitiated);
    } catch (error) {
      notify(t('plugin.failed-disable', { id }));
      console.error(error);
    }
    this.didChange();
  }

  async enablePluginAndSave(id: string): Promise<boolean> {
    const enabled = await this.enablePlugin(id, true);
    if (enabled) {
      this.enabledPlugins.add(id);
      this.requestSaveConfig();
    }
    return enabled;
  }

  async disablePluginAndSave(id: string): Promise<void> {
    this.enabledPlugins.delete(id);
    delete this.loadErrors[id];
    this.requestSaveConfig();
    await this.disablePlugin(id, true);
  }

  clearEnabledPlugins(): void {
    this.enabledPlugins.clear();
    this.requestSaveConfig();
  }

  async saveConfig(): Promise<void> {
    await this.app.vault.writeConfigJson('community-plugins', Array.from(this.enabledPlugins));
  }

  // --- install, update, uninstall ---------------------------------------------------------------

  isInstalled(id: unknown, version?: unknown): boolean {
    const manifest = typeof id === 'string' ? this.getPluginManifest(id) : null;
    return !!manifest && (version === undefined || version === null || manifest.version === version);
  }

  /** Writes a downloaded release into `dir`: `main.js`, then `styles.css`, the manifest last. */
  async writePluginFiles(dir: unknown, files: unknown): Promise<void> {
    const folder = String(dir);
    const release = files as PluginRelease;
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(folder))) await adapter.mkdir(folder);
    // Stored without the inline source map and marked, so the loader need not scan it again.
    await adapter.write(`${folder}/main.js`, `${stripSourceMap(release.mainJs)}\n${NO_SOURCEMAP_MARKER}`);
    const stylesPath = `${folder}/styles.css`;
    if (release.stylesCss !== null) await adapter.write(stylesPath, release.stylesCss);
    else if (await adapter.exists(stylesPath)) await adapter.remove(stylesPath);
    await adapter.write(`${folder}/manifest.json`, release.manifestText);
  }

  /**
   * Downloads one release from its public repository and writes it into the plugin folder
   * (plugin-loader §2.5, vault-format §5.2). Called only after the user pressed Install or Update.
   * It does not enable a plugin that was not running; a running one is restarted on the new code.
   */
  async installPlugin(repo: string, version: string, manifest: O.PluginManifest): Promise<void> {
    const id = manifest.id;
    if (!isValidManifest(manifest)) throw new Error(`Invalid plugin id: ${String(id)}`);
    const release = await downloadPluginRelease(repo, version);
    if (!isValidManifest(release.manifest) || release.manifest.id !== id) {
      throw new Error(`The release manifest of ${repo} does not describe the plugin “${id}”`);
    }
    const adapter = this.app.vault.adapter;
    const installed = this.getPluginManifest(id);
    const dir = installed?.dir ?? `${this.getPluginFolder()}/${id}`;
    if (!installed) {
      // A stale data file of an earlier installation is kept, but out of the new plugin's way.
      const dataPath = `${dir}/data.json`;
      if (await adapter.exists(dataPath)) {
        const backup = `${dataPath}.bak`;
        if (await adapter.exists(backup)) await adapter.remove(backup);
        await adapter.rename(dataPath, backup);
      }
    }
    await this.writePluginFiles(dir, release);
    const wasLoaded = !!this.getPlugin(id);
    if (wasLoaded) await this.disablePlugin(id);
    delete this.manifests[id];
    await this.loadManifest(dir);
    delete this.updates[id];
    delete this.loadErrors[id];
    if (wasLoaded) await this.enablePlugin(id, true);
    this.didChange();
  }

  async uninstallPlugin(id: string): Promise<void> {
    const manifest = this.getPluginManifest(id);
    await this.disablePluginAndSave(id);
    if (manifest) {
      const adapter = this.app.vault.adapter;
      if (await adapter.exists(manifest.dir)) await adapter.rmdir(manifest.dir, true);
    }
    delete this.manifests[id];
    delete this.updates[id];
    delete this.loadErrors[id];
    this.didChange();
  }

  async checkForUpdates(silent: boolean): Promise<void> {
    const registry = await fetchPluginList();
    const updates: Record<string, I.PluginUpdate> = {};
    await Promise.all(
      registry
        .filter((entry) => this.getPluginManifest(entry.id))
        .map(async (entry) => {
          const installed = this.getPluginManifest(entry.id);
          if (!installed) return;
          try {
            const head = await fetchHeadManifest(entry.repo);
            const version = await resolveVersion(entry.repo, head, apiVersion);
            if (version && compareVersions(version, installed.version ?? '0') > 0) {
              updates[entry.id] = { repo: entry.repo, version, manifest: head };
            }
          } catch (error) {
            console.error(`Failed to check ${entry.id} for updates`, error);
          }
        }),
    );
    this.updates = updates;
    this.lastUpdateCheck = Date.now();
    this.app.saveLocalStorage('last-plugin-update-check', this.lastUpdateCheck);
    const count = Object.keys(updates).length;
    if (!silent) notify(count === 0 ? t('plugin.updates-none') : t('plugin.updates-found', { count }));
    this.didChange();
  }

  /**
   * The automatic check (vault-format §5.4): when the per-device switch is on, plugins may run and
   * the last check is older than three days. `App` calls it when the window gets focus. It only
   * looks for updates; installing one stays the user's decision.
   */
  async checkForUpdatesIfDue(): Promise<void> {
    if (!this.autoCheckForUpdates || !this.isEnabled() || Object.keys(this.manifests).length === 0) return;
    if (Date.now() - this.lastUpdateCheck < UPDATE_CHECK_INTERVAL_MS) return;
    // Stamped first, so a burst of focus events starts one check.
    this.lastUpdateCheck = Date.now();
    await this.checkForUpdates(true);
  }

  setAutomaticUpdateCheck(enabled: boolean): void {
    this.autoCheckForUpdates = enabled;
    this.app.saveLocalStorage('plugin-automatically-check-for-updates', enabled);
  }

  /**
   * Fetches the registry's list of broken versions (at most every twelve hours) and switches off
   * any running plugin whose installed version is on it.
   */
  async checkForDeprecations(): Promise<void> {
    if (Object.keys(this.plugins).length === 0) return;
    const last = Number(this.app.loadLocalStorage('last-plugin-deprecation-check')) || 0;
    if (Date.now() - last < DEPRECATION_CHECK_INTERVAL_MS) return;
    this.deprecations = await fetchDeprecations();
    this.app.saveLocalStorage('last-plugin-deprecation-check', Date.now());
    for (const id of Object.keys(this.plugins)) {
      const manifest = this.getPluginManifest(id);
      const reason = manifest ? this.blockReason(manifest) : null;
      if (!reason) continue;
      await this.disablePluginAndSave(id);
      this.loadErrors[id] = reason;
      notify(reason, 0);
    }
  }

  // --- external changes ------------------------------------------------------------------------

  onRaw(path: string): void {
    const prefix = `${this.getPluginFolder()}/`;
    if (!path.startsWith(prefix) || !path.endsWith('/data.json')) return;
    // The folder name stands in for the id, as upstream: a plugin installed under another folder
    // name never gets the callback.
    const id = path.slice(prefix.length, -'/data.json'.length);
    if (id.includes('/') || !this.enabledPlugins.has(id)) return;
    (this.getPlugin(id) as (O.Plugin & { onConfigFileChange?: () => void }) | null)?.onConfigFileChange?.();
  }
}
