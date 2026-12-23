import type * as O from 'obsidian';
import { Platform } from './platform';

// Keyboard dispatch: scopes hold handlers, the keymap keeps a stack of scopes and feeds keydown
// events to the active one. Contract: the typings' JSDoc and plugin-loader §6.12. Where neither
// says how something behaves, the rule chosen here is stated next to the code.

/** A handler as `Scope.register` returns it: `{scope, modifiers, key, func}`. */
export interface KeymapEventHandlerInternal extends O.KeymapEventHandler {
  func: O.KeymapEventListener;
}

/** A hotkey in the `hotkeys.json` / `Command.hotkeys` shape. `modifiers` may already be compiled. */
export interface HotkeyLike {
  modifiers: O.Modifier[] | string | null;
  key: string | null;
}

type ModifierEvent = Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'OS', 'Hyper', 'Super', 'Fn', 'CapsLock']);

/**
 * Canonical string form of a modifier list: `Mod` resolved to `Meta` on macOS/iOS and `Ctrl`
 * elsewhere, duplicates dropped, names sorted and joined with commas (`['Shift', 'Mod']` ->
 * `'Meta,Shift'` on a Mac). No modifiers compile to `''`, which is different from `null` ("any").
 */
function compileModifiers(modifiers: readonly string[]): string {
  const resolved = modifiers.map((modifier) => (modifier === 'Mod' ? (Platform.isMacOS ? 'Meta' : 'Ctrl') : modifier));
  return [...new Set(resolved)].sort().join(',');
}

function decompileModifiers(modifiers: string): O.Modifier[] {
  return modifiers === '' ? [] : (modifiers.split(',') as O.Modifier[]);
}

function eventModifiers(evt: ModifierEvent): string {
  const pressed: string[] = [];
  if (evt.ctrlKey) pressed.push('Ctrl');
  if (evt.metaKey) pressed.push('Meta');
  if (evt.altKey) pressed.push('Alt');
  if (evt.shiftKey) pressed.push('Shift');
  return compileModifiers(pressed);
}

/**
 * The key a hotkey means when `event.key` is not it: the physical letter or digit for keys whose
 * produced character was changed by Shift/Alt (`!` for Shift+1, `†` for Option+T), for non-Latin
 * layouts and for dead keys. A plain ASCII letter or digit is never reinterpreted, so remapped
 * Latin layouts (Dvorak, AZERTY) keep matching by what the key types.
 *
 * Not for Ctrl+Alt on Windows: AltGr arrives there as Ctrl+Alt (and a pressed Ctrl+Alt types the
 * AltGr characters), so a character or dead key produced with it is text the layout typed (`[` is
 * AltGr+8 on a German keyboard), and a shortcut on the physical key would swallow it.
 */
function virtualKey(evt: Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'shiftKey' | 'ctrlKey'>): string {
  const key = evt.key ?? '';
  const match = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(evt.code ?? '');
  if (!match) return key;
  const physical = (match[1] ?? match[2]) as string;
  if (Platform.isWin && evt.ctrlKey && evt.altKey && key !== 'Unidentified' && key !== 'Process') return key;
  if (key === 'Dead' || key === 'Unidentified' || key === 'Process') return physical;
  if (key.length !== 1 || /[a-z0-9]/i.test(key)) return key;
  const ascii = key.charCodeAt(0) < 128;
  return !ascii || evt.altKey || evt.shiftKey ? physical : key;
}

function sameKey(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function infoMatches(info: O.KeymapInfo, ctx: O.KeymapContext): boolean {
  if (info.modifiers !== null && info.modifiers !== ctx.modifiers) return false;
  if (info.key === null) return true;
  // Case-insensitive: hotkeys.json stores "S", plugins register 'f', the event says 's' or 'S'.
  return (ctx.key !== null && sameKey(info.key, ctx.key)) || sameKey(info.key, ctx.vkey);
}

/** The context a keydown event is dispatched with. */
export function keymapContext(evt: KeyboardEvent): O.KeymapContext {
  return { modifiers: eventModifiers(evt), key: evt.key, vkey: virtualKey(evt) };
}

/**
 * Whether a keyboard event is the given hotkey. Pure; shared with the hotkey manager.
 * `modifiers: null` matches any modifier state, `[]` only "no modifiers"; `key: null` matches any key.
 */
export function matchHotkey(evt: KeyboardEvent, hotkey: HotkeyLike): boolean {
  const { modifiers, key } = hotkey;
  const compiled = modifiers === null ? null : compileModifiers(typeof modifiers === 'string' ? decompileModifiers(modifiers) : modifiers);
  return infoMatches({ modifiers: compiled, key }, keymapContext(evt));
}

export class Scope implements O.Scope {
  /** Handlers in registration order. */
  keys: KeymapEventHandlerInternal[];
  parent: Scope | undefined;
  /** Container that Tab cycles inside while this scope is active (modals); null for none. */
  tabFocusContainerEl: HTMLElement | null;

  constructor(parent?: O.Scope) {
    this.parent = parent as Scope | undefined;
    this.keys = [];
    this.tabFocusContainerEl = null;
  }

  register(modifiers: O.Modifier[] | null, key: string | null, func: O.KeymapEventListener): O.KeymapEventHandler {
    const handler: KeymapEventHandlerInternal = {
      scope: this,
      modifiers: modifiers ? compileModifiers(modifiers) : null,
      key,
      func,
    };
    this.keys.push(handler);
    return handler;
  }

  unregister(handler: O.KeymapEventHandler): void {
    const index = this.keys.indexOf(handler as KeymapEventHandlerInternal);
    if (index !== -1) this.keys.splice(index, 1);
  }

  setTabFocusContainerEl(el: HTMLElement | null): void {
    this.tabFocusContainerEl = el;
  }

  /**
   * Offers the event to this scope's matching handlers in registration order, then to the parent.
   * Returns `false` when a handler consumed the event, otherwise `undefined`.
   *
   * Return-value rule: only `false` means "handled" (the default action is prevented and the walk
   * ends). Every other value, `true` included, means "not mine": plugins return `true` exactly for
   * that (Tasks' Tab handler when its popup is closed), so later handlers and the parent still run
   * and the browser's default action stays.
   */
  handleKey(evt: KeyboardEvent, ctx: O.KeymapContext): false | undefined {
    // Snapshot: a handler may register or unregister handlers while it runs.
    for (const handler of this.keys.slice()) {
      if (!infoMatches(handler, ctx)) continue;
      if (handler.func(evt, ctx) === false) {
        evt.preventDefault();
        return false;
      }
    }
    if (this.tabFocusContainerEl && ctx.key === 'Tab' && (ctx.modifiers === '' || ctx.modifiers === 'Shift')) {
      if (cycleFocus(this.tabFocusContainerEl, evt.shiftKey)) {
        evt.preventDefault();
        return false;
      }
    }
    return this.parent ? this.parent.handleKey(evt, ctx) : undefined;
  }
}

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex], [contenteditable=""], [contenteditable="true"]';

/** Moves focus to the next/previous focusable element inside `container`, wrapping around. */
function cycleFocus(container: HTMLElement, backwards: boolean): boolean {
  // Without layout (unit tests) nothing has client rects; then visibility cannot be judged at all.
  const hasLayout = container.getClientRects().length > 0;
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => {
    if ((el as HTMLButtonElement).disabled || el.tabIndex < 0) return false;
    return !hasLayout || el.getClientRects().length > 0;
  });
  if (candidates.length === 0) return false;
  const active = container.ownerDocument.activeElement as HTMLElement | null;
  const index = active ? candidates.indexOf(active) : -1;
  const next = backwards
    ? candidates[index <= 0 ? candidates.length - 1 : index - 1]
    : candidates[index === -1 || index === candidates.length - 1 ? 0 : index + 1];
  next?.focus();
  return true;
}

export class Keymap implements O.Keymap {
  /** The scope at the bottom of the stack; active whenever no other scope is pushed. */
  rootScope: Scope;
  /** Compiled modifier state of the most recent keyboard/mouse event (`'Meta,Shift'`). */
  modifiers: string;
  /** Pushed scopes, oldest first; the last one is active. */
  private scopeStack: Scope[];

  /**
   * @param rootScope The app-level scope (`app.scope`). Nothing listens until `listen(win)` is called.
   */
  constructor(rootScope: O.Scope = new Scope()) {
    this.rootScope = rootScope as Scope;
    this.modifiers = '';
    this.scopeStack = [];
    this.onKeyEvent = this.onKeyEvent.bind(this);
    this.updateModifiers = this.updateModifiers.bind(this);
  }

  /** The scope that currently receives key events. */
  get scope(): Scope {
    return this.scopeStack[this.scopeStack.length - 1] ?? this.rootScope;
  }

  pushScope(scope: O.Scope): void {
    // Pushing a scope that is already on the stack moves it to the top instead of duplicating it.
    this.popScope(scope);
    this.scopeStack.push(scope as Scope);
  }

  popScope(scope: O.Scope): void {
    const index = this.scopeStack.indexOf(scope as Scope);
    if (index !== -1) this.scopeStack.splice(index, 1);
  }

  getRootScope(): Scope {
    return this.rootScope;
  }

  hasModifier(modifier: O.Modifier): boolean {
    return decompileModifiers(this.modifiers).includes(compileModifiers([modifier]) as O.Modifier);
  }

  /** `null` matches any state; otherwise the compiled string must equal the current state. */
  matchModifiers(modifiers: string | null): boolean {
    return modifiers === null || modifiers === this.modifiers;
  }

  updateModifiers(evt: ModifierEvent): void {
    this.modifiers = eventModifiers(evt);
  }

  /** Dispatches a keydown event to the active scope and up its parent chain. */
  onKeyEvent(evt: KeyboardEvent): void {
    this.updateModifiers(evt);
    // Keys consumed by an input method editor are not shortcuts.
    if (evt.isComposing || evt.keyCode === 229) return;
    this.scope.handleKey(evt, keymapContext(evt));
  }

  /**
   * Starts dispatching the window's keydown events (capture phase, so scopes and hotkeys see a key
   * before the editor does) and tracking the modifier state. Returns the function that stops it.
   */
  listen(win: Window = window): () => void {
    const reset = (): void => {
      this.modifiers = '';
    };
    win.addEventListener('keydown', this.onKeyEvent, true);
    win.addEventListener('keyup', this.updateModifiers, true);
    win.addEventListener('mousedown', this.updateModifiers, true);
    win.addEventListener('blur', reset);
    return () => {
      win.removeEventListener('keydown', this.onKeyEvent, true);
      win.removeEventListener('keyup', this.updateModifiers, true);
      win.removeEventListener('mousedown', this.updateModifiers, true);
      win.removeEventListener('blur', reset);
    };
  }

  static isModifier(evt: MouseEvent | TouchEvent | KeyboardEvent, modifier: O.Modifier): boolean {
    switch (modifier) {
      case 'Mod':
        return Platform.isMacOS ? evt.metaKey : evt.ctrlKey;
      case 'Ctrl':
        return evt.ctrlKey;
      case 'Meta':
        return evt.metaKey;
      case 'Shift':
        return evt.shiftKey;
      case 'Alt':
        return evt.altKey;
      default:
        return false;
    }
  }

  static isModEvent(evt?: O.UserEvent | null): O.PaneType | boolean {
    if (!evt) return false;
    const mod = Keymap.isModifier(evt as MouseEvent, 'Mod');
    // Middle click opens a new tab without any modifier.
    const middleClick = (evt as MouseEvent).button === 1;
    if (!mod) return middleClick ? 'tab' : false;
    if (evt.altKey) return evt.shiftKey ? 'window' : 'split';
    return 'tab';
  }

  /** Whether a registered handler (or any `{modifiers, key}` in compiled form) matches a context. */
  static isMatch(info: O.KeymapInfo, ctx: O.KeymapContext): boolean {
    return infoMatches(info, ctx);
  }

  /** Compiled modifier state of an event, e.g. `'Ctrl,Shift'`. */
  static getModifiers(evt: ModifierEvent): string {
    return eventModifiers(evt);
  }

  static compileModifiers(modifiers: O.Modifier[]): string {
    return compileModifiers(modifiers);
  }

  static decompileModifiers(modifiers: string): O.Modifier[] {
    return decompileModifiers(modifiers);
  }

  /** Whether a `KeyboardEvent.key` value names a modifier key itself. */
  static isModifierKey(key: string): boolean {
    return MODIFIER_KEYS.has(key);
  }
}
