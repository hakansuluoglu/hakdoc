// Property types (`app.metadataTypeManager`, design/compat/plugin-loader.md §6.8): which widget each
// frontmatter property is shown with. Assigned types live in `<configDir>/types.json` as
// `{ "types": { name: widgetId } }` (vault-format.md §1.8); a property without an assignment gets
// the widget its values suggest.
import type * as O from 'obsidian';
import { Events } from '../base/events';
import { debounce } from '../base/util';
import type * as I from '../internal';
import { inferPropertyWidget } from './property-inference';
import { createBuiltinWidgets } from './property-widgets';

/** The three assignments a vault always has (plugin-loader.md §6.8, observed in a fresh vault). */
const BUILTIN_TYPES: Readonly<Record<string, string>> = { aliases: 'aliases', cssclasses: 'multitext', tags: 'tags' };

/** How long assignments may wait before `types.json` is written: Tasks sets ten in a row at start-up. */
const SAVE_DELAY_MS = 500;
/** How long after a change to `types.json` on disk the file is read again (vault-format.md §1.1). */
const RELOAD_DELAY_MS = 500;
/** How long the property list may lag behind the metadata cache. */
const REFRESH_DELAY_MS = 200;

const hasOwn = Object.prototype.hasOwnProperty;

function setOwn<T>(record: Record<string, T>, key: string, value: T): void {
  if (key === '__proto__') Object.defineProperty(record, key, { value, enumerable: true, writable: true, configurable: true });
  else record[key] = value;
}

export class MetadataTypeManager extends Events implements I.MetadataTypeManager, I.MetadataTypeManagerBoot {
  app: I.AppInternal;
  /** Lower-cased property key → `{name, widget}` for every property seen in the vault or assigned. */
  properties: Record<string, I.PropertyInfo>;
  /** Assigned types as `types.json` has them: property name as written → widget id. */
  assignedWidgets: Record<string, string>;
  registeredTypeWidgets: Record<string, I.PropertyTypeWidget>;

  /** Lower-cased key → the name under which the assignment is stored. */
  private assignedNames: Map<string, string>;
  /** Text of `types.json` as last read or written here, to tell an own write from a foreign one. */
  private lastText: string | null;
  /** Changes made here that are not in the file yet: lower-cased key → name and widget (`null` = unset). */
  private unsaved: Map<string, { name: string; type: string | null }>;
  private loaded: boolean;
  private requestSave: O.Debouncer<[], void>;
  private requestReload: O.Debouncer<[], void>;
  private requestRefresh: O.Debouncer<[], void>;

  constructor(app: O.App) {
    super();
    this.app = app as I.AppInternal;
    this.properties = {};
    this.assignedWidgets = {};
    this.registeredTypeWidgets = createBuiltinWidgets();
    this.assignedNames = new Map();
    this.lastText = null;
    this.unsaved = new Map();
    this.loaded = false;
    this.requestSave = debounce(() => void this.save(), SAVE_DELAY_MS, true);
    this.requestReload = debounce(() => void this.reload(), RELOAD_DELAY_MS, true);
    this.requestRefresh = debounce(() => this.refreshProperties(true), REFRESH_DELAY_MS, false);
    this.assign(BUILTIN_TYPES);
    this.refreshProperties(false);
  }

  // -------------------------------------------------------------------------------------------
  // Boot
  // -------------------------------------------------------------------------------------------

  /** Reads `types.json`; a vault without one gets the three built-in assignments. Never rejects. */
  async load(): Promise<void> {
    await this.read(true);
    if (this.loaded) return;
    this.loaded = true;
    const vault = this.app.vault;
    // Another client, or the user by hand, changed the file.
    vault?.on?.('raw', (path: string) => {
      if (path === this.filePath()) this.requestReload();
    });
    // The property list follows the vault's notes. The cache exists from before this object is
    // constructed (boot step 3.3); it is reached here, at load, like every other owner's object.
    const cache = this.app.metadataCache as I.MetadataCacheInternal | undefined;
    if (cache?.on) {
      cache.on('changed', () => this.requestRefresh());
      cache.on('deleted', () => this.requestRefresh());
      cache.on('finished', () => this.refreshProperties(true));
    }
  }

  private filePath(): string {
    const vault = this.app.vault;
    return vault.getConfigFile ? vault.getConfigFile('types') : `${vault.configDir}/types.json`;
  }

  /** Takes over what the file says. Returns whether the assignments changed. */
  private async read(initial: boolean): Promise<boolean> {
    let data: unknown = null;
    try {
      data = await this.app.vault.readConfigJson('types');
    } catch (error) {
      console.warn('[metadata] could not read types.json', error);
    }
    // The file in the form it is always written in, so an own write is recognised when it comes back.
    const text = data === null || data === undefined ? null : JSON.stringify(data, null, 2);
    if (!initial && text === this.lastText) return false;
    this.lastText = text;

    const types: Record<string, string> = {};
    const stored = data && typeof data === 'object' ? (data as { types?: unknown }).types : null;
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
      for (const name of Object.keys(stored)) {
        const widget = (stored as Record<string, unknown>)[name];
        if (typeof widget === 'string' && widget !== '') setOwn(types, name, widget);
      }
    }
    const before = JSON.stringify(this.assignedWidgets);
    this.assign({ ...BUILTIN_TYPES, ...types });
    // What was changed here and not written yet stays on top of what someone else wrote.
    for (const [key, change] of this.unsaved) {
      const existing = this.assignedNames.get(key);
      if (existing !== undefined) delete this.assignedWidgets[existing];
      this.assignedNames.delete(key);
      if (change.type !== null) {
        setOwn(this.assignedWidgets, change.name, change.type);
        this.assignedNames.set(key, change.name);
      }
    }
    this.refreshProperties(false);
    return before !== JSON.stringify(this.assignedWidgets);
  }

  private async reload(): Promise<void> {
    if (await this.read(false)) this.trigger('changed');
  }

  /** Replaces all assignments. A reserved key keeps its widget whatever the file says. */
  private assign(types: Record<string, string>): void {
    this.assignedWidgets = {};
    this.assignedNames = new Map();
    for (const name of Object.keys(types)) {
      const key = name.toLowerCase();
      const reserved = this.reservedWidget(key);
      const previous = this.assignedNames.get(key);
      // Two spellings of one key in the file: the later one wins, as a later write would.
      if (previous !== undefined) delete this.assignedWidgets[previous];
      setOwn(this.assignedWidgets, name, reserved ?? types[name]!);
      this.assignedNames.set(key, name);
    }
  }

  private reservedWidget(key: string): string | null {
    for (const type of Object.keys(this.registeredTypeWidgets)) {
      if (this.registeredTypeWidgets[type]!.reservedKeys?.includes(key)) return type;
    }
    return null;
  }

  // -------------------------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------------------------

  getAllProperties(): Record<string, I.PropertyInfo> {
    return this.properties;
  }

  getPropertyInfo(name: string): I.PropertyInfo | undefined {
    const key = String(name).toLowerCase();
    return hasOwn.call(this.properties, key) ? this.properties[key] : undefined;
  }

  /** The widget id assigned to a property (case-insensitive), or `null` when its type is inferred. */
  getAssignedWidget(name: string): string | null {
    const stored = this.assignedNames.get(String(name).toLowerCase());
    return stored === undefined ? null : (this.assignedWidgets[stored] ?? null);
  }

  getWidget(type: string): I.PropertyTypeWidget | undefined {
    return hasOwn.call(this.registeredTypeWidgets, type) ? this.registeredTypeWidgets[type] : undefined;
  }

  /**
   * The widget a property is expected to have (assigned, else what the vault's values suggest,
   * else what this value suggests) and the one this value suggests. A value without a widget of
   * its own (a nested object) falls back to text.
   */
  getTypeInfo(name: string, value: unknown): { expected: I.PropertyTypeWidget; inferred: I.PropertyTypeWidget } {
    const text = this.registeredTypeWidgets.text!;
    const inferred = this.getWidget(inferPropertyWidget(value) ?? 'text') ?? text;
    const assigned = this.getAssignedWidget(name);
    const known = this.getPropertyInfo(name)?.widget;
    const expected = (assigned !== null ? this.getWidget(assigned) : undefined) ?? (known ? this.getWidget(known) : undefined) ?? inferred;
    return { expected, inferred };
  }

  // -------------------------------------------------------------------------------------------
  // Changes
  // -------------------------------------------------------------------------------------------

  /**
   * Assigns a widget to a property, saves `types.json` shortly after and fires `changed`. Nothing
   * happens when the property already has that widget (Tasks assigns its ten properties on every
   * start), or when the key is reserved for another widget.
   */
  setType(name: string, type: string): void {
    if (typeof name !== 'string' || name === '' || typeof type !== 'string' || type === '') return;
    const key = name.toLowerCase();
    const reserved = this.reservedWidget(key);
    if (reserved !== null && reserved !== type) return;
    const stored = this.assignedNames.get(key);
    if (stored !== undefined && this.assignedWidgets[stored] === type) return;
    if (stored !== undefined) delete this.assignedWidgets[stored];
    setOwn(this.assignedWidgets, name, type);
    this.assignedNames.set(key, name);
    this.unsaved.set(key, { name, type });
    this.refreshProperties(false);
    this.requestSave();
    this.trigger('changed', name);
  }

  /** Removes an assignment (the type is inferred again), saves and fires `changed`. Reserved keys stay. */
  unsetType(name: string): void {
    const key = String(name).toLowerCase();
    const stored = this.assignedNames.get(key);
    if (stored === undefined || this.reservedWidget(key) !== null) return;
    delete this.assignedWidgets[stored];
    this.assignedNames.delete(key);
    this.unsaved.set(key, { name: stored, type: null });
    this.refreshProperties(false);
    this.requestSave();
    this.trigger('changed', name);
  }

  private serialise(): string {
    return JSON.stringify({ types: this.assignedWidgets }, null, 2);
  }

  /** Writes `<configDir>/types.json`. A failed write is logged and tried again with the next change. */
  async save(): Promise<void> {
    this.requestSave.cancel();
    const text = this.serialise();
    const written = new Map(this.unsaved);
    const settle = (): void => {
      // Only what this write carried is settled; a change made while it was under way is not.
      for (const [key, change] of written) if (this.unsaved.get(key) === change) this.unsaved.delete(key);
    };
    if (text === this.lastText) {
      settle();
      return;
    }
    const previous = this.lastText;
    // Set before the write: the change event for it can arrive before the write call returns.
    this.lastText = text;
    try {
      await this.app.vault.writeConfigJson('types', JSON.parse(text));
      settle();
    } catch (error) {
      if (this.lastText === text) this.lastText = previous;
      console.warn('[metadata] could not write types.json', error);
    }
  }

  // -------------------------------------------------------------------------------------------
  // The property list
  // -------------------------------------------------------------------------------------------

  /** Rebuilds `properties` (in place: plugins keep the object) from the vault's notes and the assignments. */
  private refreshProperties(notify: boolean): void {
    const next: Record<string, I.PropertyInfo> = {};
    const cache = this.app.metadataCache as I.MetadataCacheInternal | undefined;
    let seen: Record<string, I.VaultPropertyInfo> = {};
    try {
      seen = cache?.getAllPropertyInfos?.() ?? {};
    } catch {
      // The cache of another build, or none yet: assignments alone.
    }
    for (const key of Object.keys(seen)) {
      const info = seen[key]!;
      const widget = this.getAssignedWidget(info.name) ?? info.widget;
      // `type` is not in the reference's shape; Tasks compares it and then skips its `setType`.
      setOwn(next, key, { name: info.name, widget, type: widget });
    }
    for (const [key, name] of this.assignedNames) {
      if (hasOwn.call(next, key)) continue;
      const widget = this.assignedWidgets[name]!;
      setOwn(next, key, { name, widget, type: widget });
    }
    const before = notify ? JSON.stringify(this.properties) : '';
    for (const key of Object.keys(this.properties)) delete this.properties[key];
    for (const key of Object.keys(next)) setOwn(this.properties, key, next[key]!);
    if (notify && before !== JSON.stringify(this.properties)) this.trigger('changed');
  }
}
