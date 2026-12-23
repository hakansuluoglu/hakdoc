import type * as O from 'obsidian';
import { Keymap, matchHotkey } from '../base/keymap';
import { Platform } from '../base/platform';
import { debounce } from '../base/util';
import type * as I from '../internal';

/** A hotkey as stored in `hotkeys.json`: `code`, when present, takes precedence over `key` (vault-format §1.5). */
export interface StoredHotkey extends O.Hotkey {
  code?: string;
}

type HotkeyMap = Record<string, O.Hotkey[]>;

const MAC_SYMBOLS: Record<string, string> = { Meta: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧' };
const KEY_LABELS: Record<string, string> = {
  ' ': 'Space',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
};
const MODIFIER_ORDER = ['Ctrl', 'Meta', 'Alt', 'Shift'];

/** The key a stored hotkey means: `code` wins, and `KeyX` is reduced to the letter. */
function effectiveKey(hotkey: StoredHotkey): string {
  if (typeof hotkey.code === 'string' && hotkey.code !== '') {
    const letter = /^Key([A-Z])$/.exec(hotkey.code);
    return letter ? (letter[1] as string) : hotkey.code;
  }
  return hotkey.key;
}

/** Display form of a hotkey: `⌘ ⇧ P` on Apple platforms, `Ctrl + Shift + P` elsewhere. */
export function formatHotkey(hotkey: O.Hotkey): string {
  const compiled = Keymap.compileModifiers(hotkey.modifiers ?? []);
  const modifiers = Keymap.decompileModifiers(compiled).sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
  const key = effectiveKey(hotkey);
  const keyLabel = KEY_LABELS[key] ?? (key.length === 1 ? key.toUpperCase() : key);
  if (Platform.isMacOS) return [...modifiers.map((modifier) => MAC_SYMBOLS[modifier] ?? modifier), keyLabel].join(' ');
  return [...modifiers, keyLabel].join(' + ');
}

function isHotkeyList(value: unknown): value is O.Hotkey[] {
  return Array.isArray(value) && value.every((entry) => entry && typeof entry === 'object');
}

/** `app.hotkeyManager` (plugin-loader §6.6, vault-format §1.5). */
export class HotkeyManager implements I.HotkeyManager, I.HotkeyManagerBoot {
  app: I.AppInternal;
  defaultKeys: HotkeyMap;
  /** The user overrides (`hotkeys.json`). Read them through `customKeys`, which hands out a copy. */
  _customKeys: HotkeyMap;
  baked: boolean;
  bakedHotkeys: Array<{ modifiers: string | null; key: string | null }>;
  bakedIds: string[];
  /** Text of the last `hotkeys.json` this manager wrote or read; tells an own write from a foreign one. */
  _lastFileText: string;
  /** Re-reads `hotkeys.json` after it changed on the server. */
  requestReload: O.Debouncer<[], void>;

  constructor(app: I.AppInternal) {
    this.app = app;
    this.defaultKeys = {};
    this._customKeys = {};
    this.baked = false;
    this.bakedHotkeys = [];
    this.bakedIds = [];
    this._lastFileText = '';
    this.requestReload = debounce(() => void this.reloadIfChanged(), 500, true);
    // One catch-all on the root scope dispatches every command hotkey. It calls through `this` so a
    // replaced `onTrigger` is honoured.
    app.scope.register(null, null, (evt, ctx) => this.onTrigger(evt, ctx));
  }

  get customKeys(): HotkeyMap {
    const copy: HotkeyMap = {};
    for (const [id, hotkeys] of Object.entries(this._customKeys)) copy[id] = hotkeys.map((hotkey) => ({ ...hotkey }));
    return copy;
  }

  getHotkeys(id: string): O.Hotkey[] | undefined {
    return Object.prototype.hasOwnProperty.call(this._customKeys, id) ? this._customKeys[id] : undefined;
  }

  setHotkeys(id: string, hotkeys: O.Hotkey[]): void {
    this._customKeys[id] = hotkeys;
    this.baked = false;
  }

  removeHotkeys(id: string): void {
    delete this._customKeys[id];
    this.baked = false;
  }

  getDefaultHotkeys(id: string): O.Hotkey[] | undefined {
    return Object.prototype.hasOwnProperty.call(this.defaultKeys, id) ? this.defaultKeys[id] : undefined;
  }

  addDefaultHotkeys(id: string, hotkeys: O.Hotkey[]): void {
    this.defaultKeys[id] = hotkeys;
    this.baked = false;
  }

  removeDefaultHotkeys(id: string): void {
    delete this.defaultKeys[id];
    this.baked = false;
  }

  printHotkeyForCommand(id: string): string {
    const hotkey = (this.getHotkeys(id) ?? this.getDefaultHotkeys(id))?.[0];
    return hotkey ? formatHotkey(hotkey) : '';
  }

  bake(): void {
    if (this.baked) return;
    this.bakedHotkeys = [];
    this.bakedIds = [];
    const add = (id: string, hotkeys: O.Hotkey[]): void => {
      for (const hotkey of hotkeys) {
        if (!hotkey || typeof effectiveKey(hotkey) !== 'string') continue;
        this.bakedHotkeys.push({ modifiers: Keymap.compileModifiers(hotkey.modifiers ?? []), key: effectiveKey(hotkey) });
        this.bakedIds.push(id);
      }
    };
    // User overrides first: when a user binding and another command's default share a chord, the user's wins.
    for (const [id, hotkeys] of Object.entries(this._customKeys)) add(id, hotkeys);
    for (const [id, hotkeys] of Object.entries(this.defaultKeys)) {
      if (this.getHotkeys(id) === undefined) add(id, hotkeys);
    }
    this.baked = true;
  }

  async save(): Promise<void> {
    this._lastFileText = JSON.stringify(this._customKeys, null, 2);
    await this.app.vault.writeConfigJson('hotkeys', this._customKeys);
  }

  async load(): Promise<void> {
    await this.read();
    // `raw` fires for every change under the config folder, this tab's own writes included.
    this.app.vault.on('raw', (path: string) => {
      if (path === this.app.vault.getConfigFile('hotkeys')) this.requestReload();
    });
  }

  private async read(): Promise<void> {
    let data: unknown = null;
    try {
      data = await this.app.vault.readConfigJson('hotkeys');
    } catch (error) {
      console.error('Failed to read hotkeys.json', error);
    }
    const custom: HotkeyMap = {};
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      for (const [id, hotkeys] of Object.entries(data as Record<string, unknown>)) {
        if (isHotkeyList(hotkeys)) custom[id] = hotkeys;
      }
    }
    this._customKeys = custom;
    this._lastFileText = JSON.stringify(custom, null, 2);
    this.baked = false;
  }

  private async reloadIfChanged(): Promise<void> {
    let data: unknown = null;
    try {
      data = await this.app.vault.readConfigJson('hotkeys');
    } catch {
      return;
    }
    // An echo of this tab's own save carries the text it just wrote.
    if (JSON.stringify(data ?? {}, null, 2) === this._lastFileText) return;
    await this.read();
  }

  onTrigger(evt: KeyboardEvent, _ctx: O.KeymapContext): false | void {
    this.bake();
    for (let i = 0; i < this.bakedHotkeys.length; i++) {
      const baked = this.bakedHotkeys[i]!;
      if (!matchHotkey(evt, baked)) continue;
      const command = this.app.commands.findCommand(this.bakedIds[i]!);
      if (!command) continue;
      if (evt.repeat && !command.repeatable) continue;
      // Refinement of plugin-loader §6.6: a command that reports itself unavailable does not run and
      // does not swallow the key, so browser and editor defaults stay intact (Mod+B outside an editor).
      if (command.checkCallback) {
        try {
          if (!command.checkCallback(true)) continue;
        } catch (error) {
          console.error(error);
          continue;
        }
      }
      // Through the manager at call time: plugins wrap `executeCommand` in place (seams §5).
      if (this.app.commands.executeCommand(command, evt)) return false;
    }
  }
}
