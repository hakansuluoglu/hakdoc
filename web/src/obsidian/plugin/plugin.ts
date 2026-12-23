import type { Extension } from '@codemirror/state';
import type * as O from 'obsidian';
import { Component } from '../base/component';
import { debounce } from '../base/util';
import type * as I from '../internal';
import { anyPhase, asInternal } from '../internal';
import { MarkdownPreviewRenderer } from '../markdown/renderer';

type CodeBlockHandler = (source: string, el: HTMLElement, ctx: O.MarkdownPostProcessorContext) => Promise<any> | void;

/** The post-processor registry lives in the statics of the exported class (markdown/ implements them). */
function postProcessors(): I.MarkdownPostProcessorRegistry {
  return MarkdownPreviewRenderer as unknown as I.MarkdownPostProcessorRegistry;
}

interface PropertyTypeClaim {
  plugin: Plugin;
  name: string;
  type: string;
}

interface PropertyTypeSlot {
  claims: PropertyTypeClaim[];
  /** What `properties[key]` held before the first plugin claimed the key. */
  previous: I.PropertyInfo | undefined;
}

// Per type manager, property key (lower-cased) -> plugins that asked for a type, oldest first.
const propertyTypeClaims = new WeakMap<object, Map<string, PropertyTypeSlot>>();

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT';
}

// Module functions rather than methods: every name on the `Plugin` prototype can collide with a
// member a plugin class defines for itself, so only observed names live there.

/** `<plugin folder>/data.json`; a core plugin (manifest without `dir`) uses `<configDir>/<id>.json`. */
function dataPath(plugin: Plugin): string {
  return plugin.manifest.dir ? `${plugin.manifest.dir}/data.json` : asInternal(plugin.app).vault.getConfigFile(plugin.manifest.id);
}

/** How many of its latest own stamps a plugin's data file is compared with. */
const OWN_STAMPS_KEPT = 32;
// Per plugin, the modification times its `saveData` stamped on the data file lately, oldest first.
const ownDataStamps = new WeakMap<object, number[]>();

function rememberOwnStamp(plugin: Plugin, mtime: number): void {
  const stamps = ownDataStamps.get(plugin) ?? [];
  stamps.push(mtime);
  if (stamps.length > OWN_STAMPS_KEPT) stamps.shift();
  ownDataStamps.set(plugin, stamps);
}

/**
 * Whether `mtime` is one that this plugin's own `saveData` put on its data file lately. Another
 * client stamps the file with its own clock, which may run behind this one, so no ordering of
 * times tells an echo from a foreign write; only an exact stamp does.
 */
export function isOwnDataStamp(plugin: object, mtime: number): boolean {
  return ownDataStamps.get(plugin)?.includes(mtime) ?? false;
}

async function dataModifiedTime(plugin: Plugin): Promise<number> {
  try {
    return (await plugin.app.vault.adapter.stat(dataPath(plugin)))?.mtime ?? 0;
  } catch {
    return 0;
  }
}

export abstract class Plugin extends Component implements O.Plugin {
  app: O.App;
  manifest: O.PluginManifest;
  /** Modification time `saveData` last stamped on the data file, or the one `loadData` saw; 0 until then. */
  _lastDataModifiedTime: number;
  /** The tab given to `addSettingTab`, `null` otherwise. */
  settingTab: O.PluginSettingTab | null;
  /** Set by the manager right before `unload()`; `registerView`'s cleanup closes the leaves only then. */
  _userDisabled: boolean;
  /** Debounced check for a foreign change of the data file; the manager calls it on the vault's `raw` event. */
  onConfigFileChange: O.Debouncer<[], void>;
  settings?: unknown;
  onExternalSettingsChange?(): any;

  constructor(app: O.App, manifest: O.PluginManifest) {
    super();
    this._lastDataModifiedTime = 0;
    this.settingTab = null;
    this._userDisabled = false;
    this.onConfigFileChange = debounce(() => void this._onConfigFileChange(), 50, true);
    this.app = app;
    this.manifest = manifest;
  }

  /**
   * Unlike `Component.load` this is async: `_loaded` is set before `onload()` is awaited, so a child
   * added during `onload` loads at once and the final pass over the children is a no-op for it.
   */
  async load(): Promise<void> {
    if (this._loaded) return;
    this._loaded = true;
    await this.onload();
    for (const child of this._children.slice()) await child.load();
  }

  // Plugins call the hooks through `super`, so the base versions do nothing.
  onload(): Promise<void> | void {}

  onUserEnable(): void {}

  addRibbonIcon(icon: O.IconName, title: string, callback: (evt: MouseEvent) => any): HTMLElement {
    const ribbon = asInternal(this.app).workspace.leftRibbon;
    const id = `${this.manifest.id}:${title}`;
    const buttonEl = ribbon.addRibbonItemButton(id, icon, title, callback);
    this.register(() => {
      ribbon.removeRibbonAction(id);
      buttonEl.remove();
    });
    return buttonEl;
  }

  addStatusBarItem(): HTMLElement {
    const el = asInternal(this.app).statusBar.registerStatusBarItem();
    // Only the first character outside the class-name alphabet is replaced, as observed.
    el.classList.add(`plugin-${this.manifest.id.toLowerCase().replace(/[^_a-zA-Z0-9-]/, '-')}`);
    this.register(() => el.remove());
    return el;
  }

  addCommand(command: O.Command): O.Command {
    // The plugin's own object is mutated and stored; plugins keep and compare the reference.
    command.id = `${this.manifest.id}:${command.id}`;
    command.name = `${this.manifest.name}: ${command.name}`;
    const commands = asInternal(this.app).commands;
    commands.addCommand(command);
    this.register(() => asInternal(this.app).commands.removeCommand(command.id));
    return command;
  }

  removeCommand(commandId: string): void {
    asInternal(this.app).commands.removeCommand(`${this.manifest.id}:${commandId}`);
  }

  addSettingTab(settingTab: O.PluginSettingTab): void {
    this.settingTab = settingTab;
    const setting = asInternal(this.app).setting;
    setting.addSettingTab(settingTab);
    this.register(() => {
      setting.removeSettingTab(settingTab);
      this.settingTab = null;
    });
  }

  registerView(type: string, viewCreator: O.ViewCreator): void {
    const app = asInternal(this.app);
    app.viewRegistry.registerView(type, viewCreator);
    this.register(() => {
      app.viewRegistry.unregisterView(type);
      // After a disable the user asked for, the plugin's tabs go; otherwise they stay as placeholders
      // and come back to life when the type is registered again.
      if (this._userDisabled) app.workspace.detachLeavesOfType(type);
    });
  }

  registerHoverLinkSource(id: string, info: O.HoverLinkSource): void {
    const workspace = asInternal(this.app).workspace;
    workspace.registerHoverLinkSource(id, info);
    this.register(() => workspace.unregisterHoverLinkSource(id));
  }

  registerExtensions(extensions: string[], viewType: string): void {
    const registry = asInternal(this.app).viewRegistry;
    registry.registerExtensions(extensions, viewType);
    this.register(() => registry.unregisterExtensions(extensions));
  }

  /**
   * Assigns a property type until unload; the first plugin to claim a property keeps it while loaded.
   * The claim is written to `metadataTypeManager.properties` (what the properties editor reads) and
   * never to `types.json`, so it leaves with the plugin.
   */
  registerPropertyType(name: string, type: string): void {
    const manager = asInternal(this.app).metadataTypeManager;
    const key = name.toLowerCase();
    let slots = propertyTypeClaims.get(manager);
    if (!slots) propertyTypeClaims.set(manager, (slots = new Map()));
    let slot = slots.get(key);
    if (!slot) slots.set(key, (slot = { claims: [], previous: manager.properties[key] }));
    const claim: PropertyTypeClaim = { plugin: this, name, type };
    slot.claims.push(claim);
    const apply = (): void => {
      const current = slots.get(key);
      const winner = current?.claims[0];
      if (winner) manager.properties[key] = { ...manager.properties[key], name: manager.properties[key]?.name ?? winner.name, widget: winner.type };
      else if (current?.previous) manager.properties[key] = current.previous;
      else delete manager.properties[key];
      if (current && current.claims.length === 0) slots.delete(key);
      manager.trigger('changed', key);
    };
    apply();
    this.register(() => {
      const current = slots.get(key);
      if (current) current.claims = current.claims.filter((other) => other !== claim);
      apply();
    });
  }

  registerMarkdownPostProcessor(postProcessor: O.MarkdownPostProcessor, sortOrder?: number): O.MarkdownPostProcessor {
    const workspace = this.app.workspace;
    postProcessors().registerPostProcessor(postProcessor, sortOrder);
    // The registry statics know no app; telling the reading views is this method's job (seams decision 21).
    workspace.trigger('post-processor-change');
    this.register(() => {
      postProcessors().unregisterPostProcessor(postProcessor);
      workspace.trigger('post-processor-change');
    });
    return postProcessor;
  }

  registerMarkdownCodeBlockProcessor(language: string, handler: CodeBlockHandler, sortOrder?: number): O.MarkdownPostProcessor {
    const workspace = this.app.workspace;
    const registry = postProcessors();
    const postProcessor = registry.createCodeBlockPostProcessor(language, handler);
    registry.registerPostProcessor(postProcessor, sortOrder);
    // Registered before the next call, which throws for a language that is taken after the post
    // processor was already added: the unload then still takes that post processor out again.
    this.register(() => {
      postProcessors().unregisterPostProcessor(postProcessor);
      workspace.trigger('post-processor-change');
    });
    registry.registerCodeBlockPostProcessor(language, handler);
    this.register(() => postProcessors().unregisterCodeBlockPostProcessor(language));
    workspace.trigger('post-processor-change');
    return postProcessor;
  }

  registerBasesView(viewId: string, registration: O.BasesViewRegistration): boolean {
    const bases = asInternal(this.app).internalPlugins.getEnabledPluginById('bases') as (I.InternalPluginInstance & Partial<I.CorePluginInstanceMembers['bases']>) | null;
    if (!bases || typeof bases.registerView !== 'function') return false;
    bases.registerView(viewId, registration);
    this.register(() => bases.deregisterView?.(viewId));
    return true;
  }

  registerEditorExtension(extension: Extension): void {
    const workspace = asInternal(this.app).workspace;
    workspace.registerEditorExtension(extension);
    this.register(() => workspace.unregisterEditorExtension(extension));
  }

  registerObsidianProtocolHandler(action: string, handler: O.ObsidianProtocolHandler): void {
    const protocolHandler = asInternal(this.app).workspace.protocolHandler;
    protocolHandler.register(action, handler);
    this.register(() => protocolHandler.unregister(action, handler));
  }

  registerEditorSuggest(editorSuggest: O.EditorSuggest<any>): void {
    const manager = anyPhase(this.app.workspace).editorSuggest;
    manager.addSuggest(editorSuggest);
    this.register(() => manager.removeSuggest(editorSuggest));
  }

  registerCliHandler(command: string, description: string, flags: O.CliFlags | null, handler: O.CliHandler): void {
    const cli = asInternal(this.app).cli;
    cli.registerHandler(command, `[${this.manifest.name}]: ${description}`, flags, handler);
    this.register(() => cli.unregisterHandler(command, handler));
  }

  /** CodeMirror 5 legacy: accepted and ignored. */
  registerCodeMirror(_callback: (cm: unknown) => unknown): void {}

  /** Bases formula function. Bases is not part of this release: nothing is registered, the call is accepted. */
  registerGlobalFunc(_fn: unknown): void {
    this.register(() => {});
  }

  /** Bases method function; see `registerGlobalFunc`. */
  registerInstanceFunc(_type: unknown, _fn: unknown): void {
    this.register(() => {});
  }

  /**
   * Injects `<dir>/styles.css` right before the theme's style element. The removal is an ordinary
   * entry on the cleanup stack, pushed now: it is undone before everything registered during
   * `onload` and after anything registered later.
   */
  async loadCSS(): Promise<void> {
    if (!this.manifest.dir) return;
    const path = `${this.manifest.dir}/styles.css`;
    let text: string;
    try {
      // Asked first: most plugins ship no stylesheet, and reading a missing file is a failed
      // request that the browser reports in the console on every start.
      if (!(await this.app.vault.adapter.exists(path))) return;
      text = await this.app.vault.adapter.read(path);
    } catch (error) {
      if (!isMissing(error)) console.error(`Failed to read the stylesheet of plugin ${this.manifest.id}`, error);
      return;
    }
    // Disabled while the file was on its way: nothing would ever remove the element again.
    if (!this._loaded) return;
    const el = document.createElement('style');
    el.setAttribute('type', 'text/css');
    el.textContent = text;
    const themeEl = asInternal(this.app).customCss.styleEl;
    if (themeEl.parentNode) themeEl.parentNode.insertBefore(el, themeEl);
    else document.head.appendChild(el);
    this.register(() => el.remove());
  }

  async loadData(): Promise<any> {
    const path = dataPath(this);
    let data: unknown;
    try {
      data = JSON.parse(await this.app.vault.adapter.read(path));
    } catch (error) {
      // Only a missing file is "no data yet"; anything else (unparseable or empty file included) is reported.
      if (isMissing(error)) return null;
      console.error(`Failed to read JSON from ${path}`, error);
      return undefined;
    }
    if (data && this.onExternalSettingsChange) this._lastDataModifiedTime = await dataModifiedTime(this);
    return data;
  }

  async saveData(data: any): Promise<void> {
    // The file is stamped with the time remembered here, which is how an own write is told from a
    // foreign one later: its modification time equals `_lastDataModifiedTime`.
    const mtime = Date.now();
    this._lastDataModifiedTime = mtime;
    rememberOwnStamp(this, mtime);
    try {
      await this.app.vault.adapter.write(dataPath(this), JSON.stringify(data, undefined, 2) ?? '', { mtime });
    } catch {
      // Write errors are swallowed, as upstream does.
    }
  }

  async _onConfigFileChange(): Promise<void> {
    if (!this.onExternalSettingsChange || !this._loaded) return;
    const mtime = await dataModifiedTime(this);
    // Deviation from plugin-loader §4.7, which overwrites the remembered time after every check:
    // over HTTP a check can observe save N while save N+1 is in flight, and lowering the remembered
    // time there would report save N+1 as a foreign change.
    if (mtime <= this._lastDataModifiedTime) return;
    this._lastDataModifiedTime = mtime;
    await this.onExternalSettingsChange();
    (this.settingTab as (O.PluginSettingTab & { update?: () => void }) | null)?.update?.();
  }
}
