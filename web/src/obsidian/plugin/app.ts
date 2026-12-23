import type * as O from 'obsidian';
import type { ServerApi } from '../../server/api';
import type { ServerEvents } from '../../server/events';
import { Platform } from '../base/platform';
import type * as I from '../internal';
import { buildObsidianUrl, parseObsidianUrl, parsePageUrlAction } from './protocol';

const DEFAULT_FONT_SIZE = 16;
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 30;
const DARK_SCHEME_QUERY = '(prefers-color-scheme: dark)';

/** Config keys whose change is reflected on `<body>` at once. */
const CONFIG_CLASSES: Array<[key: string, cls: string]> = [
  ['showInlineTitle', 'show-inline-title'],
  ['floatingNavigation', 'is-floating-nav'],
  ['autoFullScreen', 'auto-full-screen'],
  ['showRibbon', 'show-ribbon'],
  ['showViewHeader', 'show-view-header'],
];

const FONT_PROPERTIES: Array<[key: string, property: string]> = [
  ['interfaceFontFamily', '--font-interface-override'],
  ['textFontFamily', '--font-text-override'],
  ['monospaceFontFamily', '--font-monospace-override'],
];

/** A config folder name is valid when it is hidden, is not `.` and has no path-illegal character. */
export function isValidConfigDir(name: unknown): name is string {
  return typeof name === 'string' && name.startsWith('.') && name !== '.' && name !== '..' && !/[\\/:*?"<>|]/.test(name);
}

/** The vault's config folder on this device: `.obsidian` unless overridden in localStorage `<appId>-config`. */
export function resolveConfigDir(appId: string): string {
  try {
    const stored = localStorage.getItem(`${appId}-config`);
    if (stored) {
      const name: unknown = JSON.parse(stored);
      if (isValidConfigDir(name)) return name;
    }
  } catch {
    // Unreadable override: the default applies.
  }
  return '.obsidian';
}

/** `#rgb` / `#rrggbb` to hue (degrees), saturation and lightness (percent); `null` for anything else. */
/** How much darker than the accent the stylesheet fills buttons in the light scheme (styles/tokens-core.css). */
const LIGHT_SCHEME_FILL_SHIFT = 15;
/** Relative luminance of the stylesheet's ink for text on the accent (styles/tokens-palette.css). */
const INK_LUMINANCE = 0.008;

/**
 * Whether dark ink has more contrast than white on a fill of this accent (WCAG contrast ratio).
 * Exported for the tests.
 */
export function inkReadsBetterOn(accent: { h: number; s: number; l: number }, lightScheme: boolean): boolean {
  const l = Math.max(0, accent.l - (lightScheme ? LIGHT_SCHEME_FILL_SHIFT : 0)) / 100;
  const s = accent.s / 100;
  const k = (n: number): number => (n + accent.h / 30) % 12;
  const f = (n: number): number => l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  const linear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * linear(f(0)) + 0.7152 * linear(f(8)) + 0.0722 * linear(f(4));
  return (luminance + 0.05) / (INK_LUMINANCE + 0.05) >= 1.05 / (luminance + 0.05);
}

export function hexToHsl(color: string): { h: number; s: number; l: number } | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!match) return null;
  let hex = match[1] as string;
  if (hex.length === 3) hex = hex.replace(/./g, '$&$&');
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
}

/**
 * The application object, published as `window.app` (plugin-loader §4.1, §6.9). It constructs every
 * manager from the classes handed in as `parts` and runs the start-up sequence in `boot()`; the
 * order of both is written down, line by line, in design/seams.md §2.1.
 *
 * State lives in ordinary properties: Kanban hands a `Proxy` of the app to an editor component, and
 * a `#private` field read through a proxy throws.
 */
export class App implements I.AppInternal, I.AppBoot {
  // First group: constructed in the constructor.
  embedRegistry: I.EmbedRegistry;
  viewRegistry: I.ViewRegistry;
  api: ServerApi;
  events: ServerEvents;
  appId: string;
  title: string;
  isMobile: boolean;
  scope: I.ScopeInternal;
  keymap: I.KeymapInternal & I.KeymapBoot;
  commands: I.CommandManager;
  hotkeyManager: I.HotkeyManager & I.HotkeyManagerBoot;
  dragManager: I.DragManager;
  dom: I.AppDom;
  customCss: I.CustomCss;
  shareReceiver: unknown;
  renderContext: O.RenderContext;
  secretStorage: O.SecretStorage & I.SecretStorageBoot;
  cli: I.AppCli;
  vault: I.VaultInternal & I.VaultBoot;
  lastEvent: O.UserEvent | null;
  nextFrameEvents: Array<() => unknown>;
  nextFrameTimer: number | null;

  // Second group: constructed by `boot()` once the vault config is loaded. Until then they are
  // `undefined`; no code outside this class runs in that window.
  workspace!: I.WorkspaceInternal & I.WorkspaceBoot;
  fileManager!: I.FileManagerInternal;
  statusBar!: I.StatusBar;
  metadataCache!: I.MetadataCacheInternal & I.MetadataCacheBoot;
  metadataTypeManager!: I.MetadataTypeManager & I.MetadataTypeManagerBoot;
  foldManager!: I.FoldManager;
  internalPlugins!: I.InternalPluginManager & I.InternalPluginManagerBoot;
  plugins!: I.PluginManager & I.PluginManagerBoot;
  setting!: I.SettingModal;
  mobileToolbar!: I.MobileToolbar;
  mobileNavbar!: I.MobileNavbar;
  mobileTabSwitcher!: I.MobileTabSwitcher;
  mobileQuickActions!: I.MobileQuickActions;

  /** What `boot.ts` handed in; `tree` and `configFiles` are still in flight when the constructor returns. */
  options: I.AppOptions;
  parts: I.AppParts;
  /** Set once `boot()` has resolved. */
  booted: boolean;

  constructor(options: I.AppOptions, parts: I.AppParts) {
    const make = parts.constructors;
    this.options = options;
    this.parts = parts;
    this.booted = false;

    this.embedRegistry = new make.EmbedRegistry();
    this.viewRegistry = new make.ViewRegistry();
    this.api = options.api;
    this.events = options.events;
    this.appId = options.appId;
    this.title = options.vaultName;
    this.isMobile = Platform.isMobile;
    this.lastEvent = null;
    this.scope = new make.Scope();
    this.keymap = new make.Keymap(this.scope);
    this.commands = new make.CommandManager(this);
    this.hotkeyManager = new make.HotkeyManager(this);
    this.dragManager = new make.DragManager(this);

    // Created here, attached to the page when the shell is mounted (boot step 3.6).
    const appContainerEl = createDiv('app-container');
    const horizontalMainContainerEl = appContainerEl.createDiv('horizontal-main-container');
    const workspaceEl = horizontalMainContainerEl.createDiv('workspace');
    const statusBarEl = appContainerEl.createDiv('status-bar');
    this.dom = { appContainerEl, horizontalMainContainerEl, workspaceEl, statusBarEl };

    this.customCss = new make.CustomCss(this);
    this.shareReceiver = null;
    this.renderContext = new make.RenderContext();
    this.secretStorage = new make.SecretStorage(this);
    this.cli = new make.AppCli(this);
    this.nextFrameEvents = [];
    this.nextFrameTimer = null;
    this.vault = new make.Vault(this, new make.HttpAdapter(this.api), options.vaultName);

    const body = document.body;
    body.classList.add('obsidian-app');
    const updateFocus = (): void => void body.classList.toggle('is-focused', document.hasFocus());
    updateFocus();
    window.addEventListener('focus', updateFocus);
    window.addEventListener('blur', updateFocus);
  }

  // --- start-up --------------------------------------------------------------------------------

  /** Phases 3 to 8 of the start-up sequence; resolves once the layout is ready. */
  async boot(): Promise<void> {
    const make = this.parts.constructors;
    const progress = (phase: I.BootPhase, detail?: string): void => this.options.onProgress?.(phase, detail);

    // 3.1 - 3.2
    progress('config');
    const configDir = resolveConfigDir(this.appId);
    if (configDir !== this.vault.configDir) this.vault.setConfigDir(configDir);
    (this.vault.adapter as I.HttpAdapter & I.HttpAdapterBoot).prime(await this.options.configFiles);
    await this.vault.loadConfig();
    this.dom.appContainerEl.addClass('no-transition');

    // 3.3
    const editorSuggest = new make.EditorSuggestManager(this);
    this.workspace = new make.Workspace(this, { containerEl: this.dom.workspaceEl, editorSuggest });
    this.fileManager = new make.FileManager(this);
    this.statusBar = new make.StatusBar(this, this.dom.statusBarEl);
    this.metadataCache = new make.MetadataCache(this);
    this.metadataTypeManager = new make.MetadataTypeManager(this);
    this.foldManager = new make.FoldManager(this);
    this.internalPlugins = new make.InternalPluginManager(this);
    this.plugins = new make.PluginManager(this);
    this.setting = new make.SettingModal(this);
    this.mobileToolbar = new make.MobileToolbar(this);
    this.mobileNavbar = new make.MobileNavbar(this);
    this.mobileTabSwitcher = new make.MobileTabSwitcher(this);
    this.mobileQuickActions = new make.MobileQuickActions(this);

    // 3.4
    this.updateAccentColor();
    this.updateTheme();
    this.updateFontFamily();
    this.updateFontSize();
    this.updateTabSize();
    this.updateConfigClasses();
    this.vault.on('config-changed', (key: string) => this.onConfigChanged(key));
    window.matchMedia?.(DARK_SCHEME_QUERY)?.addEventListener?.('change', () => this.updateTheme());

    // 3.5: not awaited; `css-change` fires when theme and snippets are in.
    void this.customCss.load();

    // 3.6
    this.options.containerEl.appendChild(this.dom.appContainerEl);
    this.keymap.listen(window);
    this.listenForProtocolLinks();

    // 3.7
    await this.metadataTypeManager.load();
    await this.secretStorage.load();
    await this.hotkeyManager.load();

    // 3.8: the only place where built-in view types, embeds, commands and protocol actions register.
    for (const owner of ['vault', 'metadata', 'ui', 'workspace', 'markdown', 'editor', 'plugin'] as const) {
      this.parts.builtins[owner]?.(this);
    }

    // 4
    progress('core-plugins');
    for (const definition of this.parts.corePlugins) this.internalPlugins.loadPlugin(definition);
    await this.internalPlugins.enable();

    // 5: every enabled community plugin, one after another, with the vault still empty and no layout.
    progress('plugins');
    await this.plugins.initialize();

    // 6
    progress('vault');
    this.vault.populate(await this.options.tree);

    // 7
    progress('metadata');
    await this.metadataCache.initialize();
    progress('layout');
    await this.workspace.loadLayout();

    // 8.1
    this.workspace.markLayoutReady();
    this.booted = true;
    progress('ready');

    // 8.2
    this.runOpeningBehavior();
    window.setTimeout(() => this.dom.appContainerEl.removeClass('no-transition'), 500);
    // Off the start-up path: the registry's list of broken plugin versions, at most twice a day.
    window.setTimeout(() => void Promise.resolve(this.plugins.checkForDeprecations()).catch(() => {}), 5000);
    // The optional automatic update check runs when the user comes back to the window.
    window.addEventListener('focus', () => {
      const plugins = this.plugins as I.PluginManager & { checkForUpdatesIfDue?: () => Promise<void> };
      void plugins.checkForUpdatesIfDue?.().catch(() => {});
    });
  }

  /** What the app opens with: the config's `openBehavior`, then an action carried by the page URL. */
  runOpeningBehavior(): void {
    try {
      const behavior = String(this.vault.getConfig('openBehavior') ?? '');
      if (behavior === 'daily') this.commands.executeCommandById('daily-notes');
      else if (behavior === 'new') this.commands.executeCommandById('file-explorer:new-file');
      else if (behavior.startsWith('file:')) void this.workspace.openLinkText(behavior.slice('file:'.length), '', false);
    } catch (error) {
      console.error('Opening behaviour failed', error);
    }
    const params = parsePageUrlAction(window.location.search, window.location.hash);
    if (!params) return;
    // The action is consumed: a reload must not repeat it (think of `new` with content).
    window.history.replaceState(window.history.state, '', window.location.pathname);
    try {
      this.workspace.protocolHandler.dispatch(params);
    } catch (error) {
      console.error('URL action failed', error);
    }
  }

  /** Clicks on `obsidian://` links anywhere in the page go to the same action table. */
  listenForProtocolLinks(): void {
    document.addEventListener('click', (evt) => {
      const link = (evt.target as Element | null)?.closest?.('a[href^="obsidian://"]');
      if (!link || evt.defaultPrevented) return;
      const params = parseObsidianUrl(link.getAttribute('href') ?? '');
      if (!params) return;
      evt.preventDefault();
      try {
        this.workspace.protocolHandler.dispatch(params);
      } catch (error) {
        console.error('URL action failed', error);
      }
    });
  }

  // --- appearance ------------------------------------------------------------------------------

  onConfigChanged(key: string): void {
    if (key === 'theme') this.updateTheme();
    else if (key === 'accentColor') this.updateAccentColor();
    else if (key === 'tabSize') this.updateTabSize();
    else if (key === 'baseFontSize') this.updateFontSize();
    else if (FONT_PROPERTIES.some(([name]) => name === key)) this.updateFontFamily();
    else if (CONFIG_CLASSES.some(([name]) => name === key)) this.updateConfigClasses();
  }

  /** `theme-dark` or `theme-light`, exactly one: `obsidian` is dark, `system` follows the OS, anything else is light. */
  updateTheme(): void {
    const theme = this.vault.getConfig('theme') ?? 'system';
    const dark = theme === 'obsidian' || (theme === 'system' && !!window.matchMedia?.(DARK_SCHEME_QUERY)?.matches);
    const body = document.body;
    const changed = body.classList.contains('theme-dark') !== dark || body.classList.contains('theme-light') === dark;
    body.classList.toggle('theme-dark', dark);
    body.classList.toggle('theme-light', !dark);
    // The accent is filled darker in the light scheme, which can change what reads on it.
    if (changed) this.updateAccentColor();
    if (changed) this.workspace?.trigger('css-change');
  }

  updateAccentColor(): void {
    const style = document.body.style;
    const hsl = hexToHsl(String(this.vault.getConfig('accentColor') ?? ''));
    if (!hsl) {
      for (const property of ['--accent-h', '--accent-s', '--accent-l', '--text-on-accent']) style.removeProperty(property);
      return;
    }
    style.setProperty('--accent-h', String(hsl.h));
    style.setProperty('--accent-s', `${hsl.s}%`);
    style.setProperty('--accent-l', `${hsl.l}%`);
    // The stylesheet's own text-on-accent is dark ink, chosen for its default (light) accent. A darker
    // accent needs white text instead; which of the two reads better is a matter of contrast with the
    // colour the stylesheet actually fills with, which is darker in the light scheme.
    if (inkReadsBetterOn(hsl, document.body.classList.contains('theme-light'))) style.removeProperty('--text-on-accent');
    else style.setProperty('--text-on-accent', '#ffffff');
  }

  updateFontFamily(): void {
    const style = document.body.style;
    for (const [key, property] of FONT_PROPERTIES) {
      const value = String(this.vault.getConfig(key) ?? '').trim();
      if (value) style.setProperty(property, value);
      else style.removeProperty(property);
    }
    this.workspace?.trigger('css-change');
  }

  updateFontSize(): void {
    const size = this.getBaseFontSize();
    document.body.style.setProperty('--font-text-size', `${size}px`);
    document.documentElement.style.fontSize = `calc(${size}px * var(--preferred-text-scale, 1))`;
    this.workspace?.trigger('css-change');
  }

  updateTabSize(): void {
    const size = Number(this.vault.getConfig('tabSize')) || 4;
    document.body.style.setProperty('--indent-size', String(size));
  }

  updateConfigClasses(): void {
    for (const [key, cls] of CONFIG_CLASSES) document.body.classList.toggle(cls, !!this.vault.getConfig(key));
  }

  isDarkMode(): boolean {
    return document.body.classList.contains('theme-dark');
  }

  getTheme(): 'obsidian' | 'moonstone' {
    return this.isDarkMode() ? 'obsidian' : 'moonstone';
  }

  changeTheme(theme: string): void {
    // No animated colour transitions while every colour changes at once.
    const container = this.dom.appContainerEl;
    container.addClass('no-transition');
    window.setTimeout(() => {
      if (this.booted) container.removeClass('no-transition');
    }, 200);
    this.vault.setConfig('theme', theme);
    this.updateTheme();
  }

  getAccentColor(): string {
    const configured = String(this.vault.getConfig('accentColor') ?? '');
    if (configured) return configured;
    return getComputedStyle(document.body).getPropertyValue('--color-accent').trim();
  }

  setAccentColor(color: string): void {
    this.vault.setConfig('accentColor', color);
    this.updateAccentColor();
  }

  /** Per device: localStorage `<appId>-base-font-size`, seeded once from the config's legacy `baseFontSize`. */
  getBaseFontSize(): number {
    let size = Number(this.loadLocalStorage('base-font-size'));
    if (!Number.isFinite(size) || size <= 0) {
      size = Number(this.vault.getConfig('baseFontSize'));
      if (Number.isFinite(size) && size > 0) this.saveLocalStorage('base-font-size', Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size)));
      else size = DEFAULT_FONT_SIZE;
    }
    return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size));
  }

  setBaseFontSize(size: number): void {
    const clamped = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(Number(size) || DEFAULT_FONT_SIZE)));
    this.saveLocalStorage('base-font-size', clamped);
    this.updateFontSize();
  }

  // --- per-device storage ------------------------------------------------------------------------

  loadLocalStorage(key: string): any | null {
    try {
      const stored = localStorage.getItem(`${this.appId}-${key}`);
      return stored ? JSON.parse(stored) : null;
    } catch {
      return null;
    }
  }

  saveLocalStorage(key: string, data: unknown | null): void {
    const name = `${this.appId}-${key}`;
    try {
      // A falsy value (0, false and '' included) removes the item, as observed.
      if (data) localStorage.setItem(name, JSON.stringify(data));
      else localStorage.removeItem(name);
    } catch (error) {
      console.error(`Failed to store ${name}`, error);
    }
  }

  // --- the rest of the observed surface ----------------------------------------------------------

  /** The profile is fixed in HakDoc (always the mobile one); nothing to switch. */
  emulateMobile(_enabled: boolean): void {}

  /** HakDoc has no built-in help site yet. */
  openHelp(): void {}

  /** A browser cannot hand a file to another program; the file is opened in a new tab instead. */
  openWithDefaultApp(path: string): void {
    window.open(this.api.fileUrl(path), '_blank', 'noopener');
  }

  /** There is no system file manager to reveal a file in. */
  showInFolder(_path: string): void {}

  getObsidianUrl(file: O.TFile): string {
    return buildObsidianUrl(this.vault.getName(), file.path);
  }

  nextFrame(callback: () => unknown): void {
    this.nextFrameEvents.push(callback);
    if (this.nextFrameTimer !== null) return;
    this.nextFrameTimer = window.requestAnimationFrame(() => {
      const callbacks = this.nextFrameEvents;
      this.nextFrameEvents = [];
      this.nextFrameTimer = null;
      for (const run of callbacks) {
        try {
          run();
        } catch (error) {
          console.error(error);
        }
      }
    });
  }

  isVimEnabled(): boolean {
    return !!this.vault.getConfig('vimMode');
  }
}
