import { Component } from '../base/component';
import { debounce } from '../base/util';
import type * as O from 'obsidian';
import type * as I from '../internal';
import { downloadTheme, isValidThemeName, type RegistryTheme, type ThemeManifest } from './registry';

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT';
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/**
 * `app.customCss`: the community theme and the CSS snippets (plugin-loader §6.5, vault-format §1.10).
 * Stylesheets are real `<style>` elements holding the files' original text, because Style Settings
 * reads them back from the document: the theme element first, then one element per enabled snippet
 * in alphabetical order. Plugin stylesheets are inserted right before the theme element.
 */
export class CustomCss extends Component implements I.CustomCss {
  app: I.AppInternal;
  styleEl: HTMLStyleElement;
  extraStyleEls: HTMLStyleElement[];
  theme: string;
  themes: Record<string, ThemeManifest & { name: string }>;
  oldThemes: string[];
  snippets: string[];
  enabledSnippets: Set<string>;
  disabled: boolean;
  csscache: Map<string, string>;
  updates: unknown;
  /** Re-scans and re-applies after files under the themes or snippets folder changed on the server. */
  requestReload: O.Debouncer<[], void>;
  /** Resolves when the first load has applied theme and snippets. */
  loaded: Promise<void> | null;
  /** Counts `loadSnippets` calls, so a slower, older one gives way to the newest. */
  snippetGeneration: number;

  constructor(app: I.AppInternal) {
    super();
    this.app = app;
    this.styleEl = document.createElement('style');
    this.styleEl.setAttribute('type', 'text/css');
    // In the document from construction: every plugin stylesheet is inserted right before it.
    document.head.appendChild(this.styleEl);
    this.extraStyleEls = [];
    this.theme = '';
    this.themes = {};
    this.oldThemes = [];
    this.snippets = [];
    this.enabledSnippets = new Set();
    this.disabled = false;
    this.csscache = new Map();
    this.updates = {};
    this.requestReload = debounce(() => void this.reloadFromDisk(), 200, true);
    this.loaded = null;
    this.snippetGeneration = 0;
  }

  onload(): Promise<void> {
    const vault = this.app.vault;
    this.theme = String(vault.getConfig('cssTheme') ?? '');
    this.enabledSnippets = new Set(this.configuredSnippets());
    this.registerEvent(
      vault.on('raw', (path: string) => {
        if (path.startsWith(this.getThemeFolder() + '/') || path.startsWith(this.getSnippetsFolder() + '/')) this.requestReload();
      }),
    );
    this.registerEvent(vault.on('config-changed', (key: string) => this.onConfigChanged(key)));
    this.loaded = (async () => {
      await Promise.all([this.readThemes(), this.readSnippets()]);
      await Promise.all([this.loadTheme(), this.loadSnippets()]);
      this.notifyChange();
    })().catch((error: unknown) => console.error('Failed to load custom CSS', error));
    return this.loaded;
  }

  onunload(): void {
    this.requestReload.cancel();
    for (const el of this.extraStyleEls) el.remove();
    this.extraStyleEls = [];
    this.styleEl.textContent = '';
  }

  private configuredSnippets(): string[] {
    const value = this.app.vault.getConfig('enabledCssSnippets');
    return Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [];
  }

  private notifyChange(): void {
    // Host triggers carry no argument: Style Settings marks its own with `{ source }` and skips those.
    this.app.workspace?.trigger('css-change');
  }

  private onConfigChanged(key: string): void {
    if (key === 'cssTheme') {
      const name = String(this.app.vault.getConfig('cssTheme') ?? '');
      if (name === this.theme) return;
      this.theme = name;
      void this.loadTheme().then(() => this.notifyChange());
    } else if (key === 'enabledCssSnippets') {
      const next = this.configuredSnippets();
      if (next.length === this.enabledSnippets.size && next.every((name) => this.enabledSnippets.has(name))) return;
      this.enabledSnippets = new Set(next);
      void this.loadSnippets().then(() => this.notifyChange());
    }
  }

  private async reloadFromDisk(): Promise<void> {
    this.csscache.clear();
    await Promise.all([this.readThemes(), this.readSnippets()]);
    await Promise.all([this.loadTheme(), this.loadSnippets()]);
    this.notifyChange();
  }

  private async readCss(path: string): Promise<string | null> {
    const cachedText = this.csscache.get(path);
    if (cachedText !== undefined) return cachedText;
    try {
      const text = await this.app.vault.adapter.read(path);
      this.csscache.set(path, text);
      return text;
    } catch (error) {
      if (!isMissing(error)) console.error(`Failed to read ${path}`, error);
      return null;
    }
  }

  getThemeFolder(): string {
    return `${this.app.vault.configDir}/themes`;
  }

  getSnippetsFolder(): string {
    return `${this.app.vault.configDir}/snippets`;
  }

  getThemePath(name: string): string {
    return `${this.getThemeFolder()}/${name}/theme.css`;
  }

  getSnippetPath(name: string): string {
    return `${this.getSnippetsFolder()}/${name}.css`;
  }

  isDarkMode(): boolean {
    return document.body.classList.contains('theme-dark');
  }

  isThemeInstalled(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.themes, name) || this.oldThemes.includes(name);
  }

  setTheme(name: string): void {
    this.theme = name;
    this.app.vault.setConfig('cssTheme', name);
    void this.loadTheme().then(() => this.notifyChange());
  }

  setCssEnabledStatus(snippet: string, enabled: boolean): void {
    if (enabled) this.enabledSnippets.add(snippet);
    else this.enabledSnippets.delete(snippet);
    // Stored in the order of the snippet list, like the style elements themselves.
    const stored = [...this.enabledSnippets].sort((a, b) => a.localeCompare(b));
    this.app.vault.setConfig('enabledCssSnippets', stored);
    void this.loadSnippets().then(() => this.notifyChange());
  }

  async loadTheme(_name?: unknown): Promise<void> {
    const name = this.theme;
    let text = '';
    if (name && !this.disabled) {
      // A folder theme wins over a legacy single-file theme of the same name.
      text = (await this.readCss(this.getThemePath(name))) ?? (await this.readCss(`${this.getThemeFolder()}/${name}.css`)) ?? '';
    }
    // The setting may have changed while the file was on its way, and so may the switch: a load
    // that started before `globallyDisable()` must not put the theme back.
    if (name !== this.theme) return;
    if (this.disabled) text = '';
    if (this.styleEl.textContent !== text) this.styleEl.textContent = text;
  }

  async loadSnippets(): Promise<void> {
    // Only the call started last may write: an older, slower one would bring back snippets that
    // were switched off (or all custom CSS that was disabled) while its files were on their way.
    const generation = ++this.snippetGeneration;
    const names = this.disabled ? [] : this.snippets.filter((name) => this.enabledSnippets.has(name));
    const texts = await Promise.all(names.map((name) => this.readCss(this.getSnippetPath(name))));
    if (generation !== this.snippetGeneration) return;
    for (const el of this.extraStyleEls) el.remove();
    this.extraStyleEls = [];
    let anchor: Element = this.styleEl;
    texts.forEach((text) => {
      if (text === null) return;
      const el = document.createElement('style');
      el.setAttribute('type', 'text/css');
      el.textContent = text;
      anchor.insertAdjacentElement('afterend', el);
      anchor = el;
      this.extraStyleEls.push(el);
    });
  }

  async readThemes(_a?: unknown): Promise<void> {
    const adapter = this.app.vault.adapter;
    const themes: Record<string, ThemeManifest & { name: string }> = {};
    const oldThemes: string[] = [];
    let listing: O.ListedFiles;
    try {
      listing = await adapter.list(this.getThemeFolder());
    } catch (error) {
      if (!isMissing(error)) console.error('Failed to list themes', error);
      this.themes = themes;
      this.oldThemes = oldThemes;
      return;
    }
    await Promise.all(
      listing.folders.map(async (folder) => {
        const name = baseName(folder);
        if (!isValidThemeName(name)) return;
        try {
          const manifest = JSON.parse(await adapter.read(`${folder}/manifest.json`)) as ThemeManifest;
          // A theme folder counts only when its manifest names the folder and the stylesheet exists.
          if (manifest?.name !== name || !(await adapter.exists(`${folder}/theme.css`))) return;
          themes[name] = { ...manifest, name };
        } catch (error) {
          if (!isMissing(error)) console.error(`Failed to read the manifest of theme ${name}`, error);
        }
      }),
    );
    for (const file of listing.files) {
      const fileName = baseName(file);
      if (fileName.endsWith('.css') && !fileName.startsWith('.')) oldThemes.push(fileName.slice(0, -4));
    }
    this.themes = Object.fromEntries(Object.entries(themes).sort(([a], [b]) => a.localeCompare(b)));
    this.oldThemes = oldThemes.sort((a, b) => a.localeCompare(b));
  }

  async readSnippets(_a?: unknown): Promise<void> {
    let listing: O.ListedFiles;
    try {
      listing = await this.app.vault.adapter.list(this.getSnippetsFolder());
    } catch (error) {
      if (!isMissing(error)) console.error('Failed to list snippets', error);
      this.snippets = [];
      return;
    }
    this.snippets = listing.files
      .map(baseName)
      .filter((name) => name.endsWith('.css') && !name.startsWith('.'))
      .map((name) => name.slice(0, -4))
      .sort((a, b) => a.localeCompare(b));
  }

  async reloadTheme(): Promise<void> {
    this.csscache.delete(this.getThemePath(this.theme));
    await this.loadTheme();
    this.notifyChange();
  }

  /**
   * Downloads a registry theme into `<configDir>/themes/<name>/` (vault-format §5.5). Only called
   * after the user pressed Install. Upstream's two arguments are observed by arity only; ours are
   * the registry entry and, optionally, whether to activate the theme afterwards.
   */
  async installTheme(entry: unknown, use?: unknown): Promise<void> {
    const theme = entry as RegistryTheme;
    if (!isValidThemeName(theme?.name)) throw new Error(`Invalid theme name: ${String(theme?.name)}`);
    const download = await downloadTheme(theme);
    const adapter = this.app.vault.adapter;
    const folder = `${this.getThemeFolder()}/${theme.name}`;
    if (!(await adapter.exists(folder))) await adapter.mkdir(folder);
    await adapter.write(`${folder}/manifest.json`, download.manifestText);
    await adapter.write(`${folder}/theme.css`, download.css);
    const legacy = `${this.getThemeFolder()}/${theme.name}.css`;
    if (await adapter.exists(legacy)) await adapter.remove(legacy);
    this.csscache.delete(this.getThemePath(theme.name));
    await this.readThemes();
    if (use) this.setTheme(theme.name);
    else if (this.theme === theme.name) await this.reloadTheme();
  }

  async removeTheme(name: string): Promise<void> {
    if (!isValidThemeName(name)) return;
    const adapter = this.app.vault.adapter;
    const folder = `${this.getThemeFolder()}/${name}`;
    if (await adapter.exists(folder)) await adapter.rmdir(folder, true);
    const legacy = `${this.getThemeFolder()}/${name}.css`;
    if (await adapter.exists(legacy)) await adapter.remove(legacy);
    this.csscache.delete(this.getThemePath(name));
    await this.readThemes();
    if (this.theme === name) this.setTheme('');
  }

  /** Upstream compares installed themes with the registry; HakDoc updates a theme by installing it again. */
  async checkForUpdates(): Promise<void> {}

  globallyDisable(): void {
    if (this.disabled) return;
    this.disabled = true;
    void Promise.all([this.loadTheme(), this.loadSnippets()]).then(() => this.notifyChange());
  }

  globallyEnable(): void {
    if (!this.disabled) return;
    this.disabled = false;
    void Promise.all([this.loadTheme(), this.loadSnippets()]).then(() => this.notifyChange());
  }

  setTranslucency(_enabled: boolean): void {}
}
