import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keymap, keymapContext, matchHotkey, Scope, type KeymapEventHandlerInternal } from './keymap';
import { Platform } from './platform';

const savedMac = Platform.isMacOS;

function setMac(mac: boolean): void {
  Platform.isMacOS = mac;
}

function keydown(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  return new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
}

beforeEach(() => setMac(false));
afterEach(() => {
  setMac(savedMac);
  document.body.innerHTML = '';
});

describe('modifier compilation', () => {
  it('resolves Mod to Ctrl off macOS and to Meta on macOS', () => {
    expect(Keymap.compileModifiers(['Mod'])).toBe('Ctrl');
    setMac(true);
    expect(Keymap.compileModifiers(['Mod'])).toBe('Meta');
  });

  it('canonicalises order and drops duplicates', () => {
    expect(Keymap.compileModifiers(['Shift', 'Mod'])).toBe('Ctrl,Shift');
    expect(Keymap.compileModifiers(['Shift', 'Alt', 'Meta', 'Ctrl'])).toBe('Alt,Ctrl,Meta,Shift');
    expect(Keymap.compileModifiers(['Mod', 'Ctrl'])).toBe('Ctrl');
    expect(Keymap.compileModifiers([])).toBe('');
    setMac(true);
    expect(Keymap.compileModifiers(['Shift', 'Mod'])).toBe('Meta,Shift');
  });

  it('decompiles back to a list', () => {
    expect(Keymap.decompileModifiers('')).toEqual([]);
    expect(Keymap.decompileModifiers('Ctrl,Shift')).toEqual(['Ctrl', 'Shift']);
  });

  it('reads the modifier state of an event', () => {
    expect(Keymap.getModifiers(keydown('a'))).toBe('');
    expect(Keymap.getModifiers(keydown('a', { shiftKey: true, ctrlKey: true }))).toBe('Ctrl,Shift');
    expect(Keymap.getModifiers(keydown('a', { metaKey: true, altKey: true }))).toBe('Alt,Meta');
  });

  it('knows which keys are modifier keys', () => {
    expect(Keymap.isModifierKey('Shift')).toBe(true);
    expect(Keymap.isModifierKey('Control')).toBe(true);
    expect(Keymap.isModifierKey('a')).toBe(false);
    expect(Keymap.isModifierKey('Enter')).toBe(false);
  });
});

describe('Keymap.isModifier / isModEvent', () => {
  it('isModifier maps Mod per platform and the others directly', () => {
    const ctrl = keydown('a', { ctrlKey: true });
    const meta = keydown('a', { metaKey: true });
    expect(Keymap.isModifier(ctrl, 'Mod')).toBe(true);
    expect(Keymap.isModifier(meta, 'Mod')).toBe(false);
    expect(Keymap.isModifier(ctrl, 'Ctrl')).toBe(true);
    expect(Keymap.isModifier(meta, 'Meta')).toBe(true);
    expect(Keymap.isModifier(keydown('a', { shiftKey: true }), 'Shift')).toBe(true);
    expect(Keymap.isModifier(keydown('a', { altKey: true }), 'Alt')).toBe(true);
    expect(Keymap.isModifier(keydown('a'), 'Shift')).toBe(false);
    setMac(true);
    expect(Keymap.isModifier(ctrl, 'Mod')).toBe(false);
    expect(Keymap.isModifier(meta, 'Mod')).toBe(true);
    expect(Keymap.isModifier(new MouseEvent('click', { metaKey: true }), 'Mod')).toBe(true);
  });

  it('isModEvent follows the documented table', () => {
    expect(Keymap.isModEvent(null)).toBe(false);
    expect(Keymap.isModEvent(undefined)).toBe(false);
    expect(Keymap.isModEvent(new MouseEvent('click'))).toBe(false);
    expect(Keymap.isModEvent(new MouseEvent('click', { shiftKey: true, altKey: true }))).toBe(false);
    expect(Keymap.isModEvent(new MouseEvent('click', { ctrlKey: true }))).toBe('tab');
    expect(Keymap.isModEvent(new MouseEvent('auxclick', { button: 1 }))).toBe('tab');
    expect(Keymap.isModEvent(new MouseEvent('click', { ctrlKey: true, altKey: true }))).toBe('split');
    expect(Keymap.isModEvent(new MouseEvent('click', { ctrlKey: true, altKey: true, shiftKey: true }))).toBe('window');
    expect(Keymap.isModEvent(keydown('Enter', { ctrlKey: true }))).toBe('tab');
    expect(Keymap.isModEvent(keydown('Enter'))).toBe(false);
    // On macOS it is Cmd, and Ctrl alone is nothing.
    setMac(true);
    expect(Keymap.isModEvent(new MouseEvent('click', { ctrlKey: true }))).toBe(false);
    expect(Keymap.isModEvent(new MouseEvent('click', { metaKey: true }))).toBe('tab');
  });
});

describe('matchHotkey', () => {
  it('matches keys case-insensitively and modifiers exactly', () => {
    expect(matchHotkey(keydown('s', { ctrlKey: true }), { modifiers: ['Mod'], key: 'S' })).toBe(true);
    expect(matchHotkey(keydown('S', { ctrlKey: true, shiftKey: true }), { modifiers: ['Mod', 'Shift'], key: 's' })).toBe(true);
    expect(matchHotkey(keydown('s', { ctrlKey: true, shiftKey: true }), { modifiers: ['Mod'], key: 'S' })).toBe(false);
    expect(matchHotkey(keydown('s'), { modifiers: ['Mod'], key: 'S' })).toBe(false);
    expect(matchHotkey(keydown('Enter'), { modifiers: [], key: 'Enter' })).toBe(true);
    expect(matchHotkey(keydown('F2'), { modifiers: [], key: 'F2' })).toBe(true);
    expect(matchHotkey(keydown(']', { ctrlKey: true }), { modifiers: ['Mod'], key: ']' })).toBe(true);
  });

  it('treats [] as "no modifiers" and null as "any modifiers"', () => {
    const plain = keydown('Enter');
    const withCtrl = keydown('Enter', { ctrlKey: true });
    expect(matchHotkey(plain, { modifiers: [], key: 'Enter' })).toBe(true);
    expect(matchHotkey(withCtrl, { modifiers: [], key: 'Enter' })).toBe(false);
    expect(matchHotkey(plain, { modifiers: null, key: 'Enter' })).toBe(true);
    expect(matchHotkey(withCtrl, { modifiers: null, key: 'Enter' })).toBe(true);
    expect(matchHotkey(withCtrl, { modifiers: null, key: null })).toBe(true);
    expect(matchHotkey(withCtrl, { modifiers: ['Mod'], key: null })).toBe(true);
  });

  it('accepts already compiled modifiers and resolves Mod per platform', () => {
    expect(matchHotkey(keydown('p', { ctrlKey: true, shiftKey: true }), { modifiers: 'Ctrl,Shift', key: 'P' })).toBe(true);
    expect(matchHotkey(keydown('p', { ctrlKey: true, shiftKey: true }), { modifiers: 'Mod,Shift', key: 'P' })).toBe(true);
    setMac(true);
    expect(matchHotkey(keydown('p', { metaKey: true }), { modifiers: ['Mod'], key: 'P' })).toBe(true);
    expect(matchHotkey(keydown('p', { ctrlKey: true }), { modifiers: ['Mod'], key: 'P' })).toBe(false);
    expect(matchHotkey(keydown('p', { ctrlKey: true }), { modifiers: ['Ctrl'], key: 'P' })).toBe(true);
  });

  it('falls back to the physical key when Shift/Alt or the layout changed the character', () => {
    // Shift+1 types "!", Option+T types a dagger on macOS, a Cyrillic layout types a Cyrillic letter.
    expect(matchHotkey(keydown('!', { code: 'Digit1', shiftKey: true, ctrlKey: true }), { modifiers: ['Mod', 'Shift'], key: '1' })).toBe(true);
    expect(matchHotkey(keydown('†', { code: 'KeyT', altKey: true }), { modifiers: ['Alt'], key: 'T' })).toBe(true);
    expect(matchHotkey(keydown('ы', { code: 'KeyS', ctrlKey: true }), { modifiers: ['Mod'], key: 'S' })).toBe(true);
    expect(matchHotkey(keydown('Dead', { code: 'KeyN', altKey: true }), { modifiers: ['Alt'], key: 'N' })).toBe(true);
  });

  it('never reinterprets a plain ASCII letter, so remapped Latin layouts match what the key types', () => {
    // Dvorak: the physical S key types "o".
    const dvorak = keydown('o', { code: 'KeyS', ctrlKey: true });
    expect(matchHotkey(dvorak, { modifiers: ['Mod'], key: 'O' })).toBe(true);
    expect(matchHotkey(dvorak, { modifiers: ['Mod'], key: 'S' })).toBe(false);
    expect(keymapContext(dvorak)).toEqual({ modifiers: 'Ctrl', key: 'o', vkey: 'o' });
  });
});

describe('Scope', () => {
  it('starts with the documented own state', () => {
    const parent = new Scope();
    const scope = new Scope(parent);
    expect(scope.keys).toEqual([]);
    expect(scope.parent).toBe(parent);
    expect(parent.parent).toBeUndefined();
  });

  it('register returns {scope, modifiers, key, func} with compiled modifiers', () => {
    const scope = new Scope();
    const func = (): void => {};
    const handler = scope.register(['Mod', 'Shift'], 'L', func) as KeymapEventHandlerInternal;
    expect(handler).toEqual({ scope, modifiers: 'Ctrl,Shift', key: 'L', func });
    expect(scope.keys).toEqual([handler]);
    expect(scope.register(null, null, func).modifiers).toBeNull();
    expect(scope.register([], 'Enter', func).modifiers).toBe('');
    setMac(true);
    expect(scope.register(['Mod'], 'f', func).modifiers).toBe('Meta');
  });

  it('unregister removes exactly that handler', () => {
    const scope = new Scope();
    const a = scope.register([], 'a', () => {});
    const b = scope.register([], 'b', () => {});
    scope.unregister(a);
    scope.unregister(a);
    expect(scope.keys).toEqual([b]);
  });

  it('keeps ([], Enter) and ([Mod], Enter) apart', () => {
    const scope = new Scope();
    const plain = vi.fn(() => false);
    const mod = vi.fn(() => false);
    scope.register([], 'Enter', plain);
    scope.register(['Mod'], 'Enter', mod);
    const evt = keydown('Enter', { ctrlKey: true });
    scope.handleKey(evt, keymapContext(evt));
    expect(plain).not.toHaveBeenCalled();
    expect(mod).toHaveBeenCalledTimes(1);
    const evt2 = keydown('Enter');
    scope.handleKey(evt2, keymapContext(evt2));
    expect(plain).toHaveBeenCalledTimes(1);
    expect(mod).toHaveBeenCalledTimes(1);
  });

  it('passes the event and a {modifiers, key, vkey} context to the listener', () => {
    const scope = new Scope();
    const func = vi.fn();
    scope.register(['Mod'], 'f', func);
    const evt = keydown('F', { ctrlKey: true, code: 'KeyF' });
    scope.handleKey(evt, keymapContext(evt));
    expect(func).toHaveBeenCalledWith(evt, { modifiers: 'Ctrl', key: 'F', vkey: 'F' });
  });

  it('false prevents the default action and stops the walk', () => {
    const parent = new Scope();
    const scope = new Scope(parent);
    const later = vi.fn();
    const inParent = vi.fn();
    scope.register([], 'Escape', () => false);
    scope.register([], 'Escape', later);
    parent.register([], 'Escape', inParent);
    const evt = keydown('Escape');
    expect(scope.handleKey(evt, keymapContext(evt))).toBe(false);
    expect(evt.defaultPrevented).toBe(true);
    expect(later).not.toHaveBeenCalled();
    expect(inParent).not.toHaveBeenCalled();
  });

  it('undefined lets later handlers and then the parent chain have the event', () => {
    const root = new Scope();
    const middle = new Scope(root);
    const scope = new Scope(middle);
    const order: string[] = [];
    scope.register([], 'x', () => void order.push('first'));
    scope.register(null, null, () => void order.push('catch-all'));
    middle.register([], 'y', () => void order.push('other key'));
    root.register([], 'x', () => {
      order.push('root');
      return false;
    });
    const evt = keydown('x');
    expect(scope.handleKey(evt, keymapContext(evt))).toBe(false);
    expect(order).toEqual(['first', 'catch-all', 'root']);
    expect(evt.defaultPrevented).toBe(true);
  });

  it('only false consumes: true (or any other value) lets later handlers and the parent run', () => {
    const parent = new Scope();
    const scope = new Scope(parent);
    const later = vi.fn(() => 0);
    const inParent = vi.fn(() => 'whatever');
    scope.register(['Mod'], 'Enter', () => true);
    scope.register(['Mod'], 'Enter', later);
    parent.register(['Mod'], 'Enter', inParent);
    const evt = keydown('Enter', { ctrlKey: true });
    expect(scope.handleKey(evt, keymapContext(evt))).toBeUndefined();
    expect(evt.defaultPrevented).toBe(false);
    expect(later).toHaveBeenCalledTimes(1);
    expect(inParent).toHaveBeenCalledTimes(1);
  });

  it('returns undefined when nothing claims the event', () => {
    const scope = new Scope(new Scope());
    const evt = keydown('q');
    expect(scope.handleKey(evt, keymapContext(evt))).toBeUndefined();
    expect(evt.defaultPrevented).toBe(false);
  });

  it('tolerates handlers that unregister themselves while running', () => {
    const scope = new Scope();
    const second = vi.fn();
    const first = scope.register([], 'a', () => {
      scope.unregister(first);
    });
    scope.register([], 'a', second);
    const evt = keydown('a');
    scope.handleKey(evt, keymapContext(evt));
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('cycles Tab focus inside the tab-focus container', () => {
    const container = document.body.createDiv();
    const a = container.createEl('button');
    const skipped = container.createEl('button');
    skipped.disabled = true;
    const b = container.createEl('input');
    const outside = document.body.createEl('button');
    const scope = new Scope();
    scope.setTabFocusContainerEl(container);
    const press = (shiftKey = false): KeyboardEvent => {
      const evt = keydown('Tab', { shiftKey });
      scope.handleKey(evt, keymapContext(evt));
      return evt;
    };
    outside.focus();
    expect(press().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(a);
    press();
    expect(document.activeElement).toBe(b);
    press();
    expect(document.activeElement).toBe(a); // wraps
    press(true);
    expect(document.activeElement).toBe(b); // backwards wraps too
    // A handler that claims Tab wins over the focus cycle.
    scope.register([], 'Tab', () => false);
    press();
    expect(document.activeElement).toBe(b);
  });
});

describe('Keymap', () => {
  it('starts on the root scope and exposes it', () => {
    const root = new Scope();
    const keymap = new Keymap(root);
    expect(keymap.rootScope).toBe(root);
    expect(keymap.getRootScope()).toBe(root);
    expect(keymap.scope).toBe(root);
    expect(keymap.modifiers).toBe('');
    expect(new Keymap().rootScope).toBeInstanceOf(Scope);
  });

  it('pushScope makes a scope active; popScope restores the one below', () => {
    const root = new Scope();
    const keymap = new Keymap(root);
    const a = new Scope(root);
    const b = new Scope(root);
    keymap.pushScope(a);
    keymap.pushScope(b);
    expect(keymap.scope).toBe(b);
    keymap.popScope(b);
    expect(keymap.scope).toBe(a);
    keymap.popScope(a);
    expect(keymap.scope).toBe(root);
  });

  it('popScope of a scope that is not active removes it from the stack', () => {
    const keymap = new Keymap();
    const a = new Scope();
    const b = new Scope();
    keymap.pushScope(a);
    keymap.pushScope(b);
    keymap.popScope(a);
    expect(keymap.scope).toBe(b);
    keymap.popScope(b);
    expect(keymap.scope).toBe(keymap.rootScope);
    expect(() => keymap.popScope(a)).not.toThrow();
  });

  it('pushing a scope twice moves it to the top instead of duplicating it', () => {
    const keymap = new Keymap();
    const a = new Scope();
    const b = new Scope();
    keymap.pushScope(a);
    keymap.pushScope(b);
    keymap.pushScope(a);
    expect(keymap.scope).toBe(a);
    keymap.popScope(a);
    expect(keymap.scope).toBe(b);
  });

  it('dispatches window keydown events to the active scope and walks up to the root', () => {
    const root = new Scope();
    const keymap = new Keymap(root);
    const stop = keymap.listen(window);
    const order: string[] = [];
    root.register(['Mod'], 'P', () => {
      order.push('root');
      return false;
    });
    const modal = new Scope(root);
    modal.register([], 'Escape', () => {
      order.push('modal');
      return false;
    });
    keymap.pushScope(modal);

    const target = document.body.createEl('input');
    const escape = keydown('Escape');
    target.dispatchEvent(escape);
    const palette = keydown('p', { ctrlKey: true });
    target.dispatchEvent(palette);
    expect(order).toEqual(['modal', 'root']);
    expect(escape.defaultPrevented).toBe(true);
    expect(palette.defaultPrevented).toBe(true);

    const other = keydown('z');
    target.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);

    stop();
    target.dispatchEvent(keydown('Escape'));
    expect(order).toEqual(['modal', 'root']);
  });

  it('a pushed scope without a parent shields the root scope', () => {
    const root = new Scope();
    const keymap = new Keymap(root);
    const stop = keymap.listen(window);
    const rootHandler = vi.fn(() => false);
    root.register(['Mod'], 'P', rootHandler);
    keymap.pushScope(new Scope());
    document.body.dispatchEvent(keydown('p', { ctrlKey: true }));
    expect(rootHandler).not.toHaveBeenCalled();
    stop();
  });

  it('sees a key before a bubbling listener on the target does', () => {
    const keymap = new Keymap();
    const stop = keymap.listen(window);
    keymap.rootScope.register(['Mod'], 'S', () => false);
    const target = document.body.createEl('textarea');
    let prevented: boolean | undefined;
    target.addEventListener('keydown', (evt) => (prevented = evt.defaultPrevented));
    target.dispatchEvent(keydown('s', { ctrlKey: true }));
    expect(prevented).toBe(true);
    stop();
  });

  it('ignores keys that belong to an input method composition', () => {
    const keymap = new Keymap();
    const handler = vi.fn(() => false);
    keymap.rootScope.register([], 'Enter', handler);
    keymap.onKeyEvent(keydown('Enter', { isComposing: true }));
    expect(handler).not.toHaveBeenCalled();
    keymap.onKeyEvent(keydown('Enter'));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('tracks the modifier state of the latest event', () => {
    const keymap = new Keymap();
    const stop = keymap.listen(window);
    document.body.dispatchEvent(keydown('Shift', { shiftKey: true, ctrlKey: true }));
    expect(keymap.modifiers).toBe('Ctrl,Shift');
    expect(keymap.hasModifier('Shift')).toBe(true);
    expect(keymap.hasModifier('Mod')).toBe(true);
    expect(keymap.hasModifier('Alt')).toBe(false);
    expect(keymap.matchModifiers('Ctrl,Shift')).toBe(true);
    expect(keymap.matchModifiers('Ctrl')).toBe(false);
    expect(keymap.matchModifiers(null)).toBe(true);
    document.body.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
    expect(keymap.modifiers).toBe('');
    document.body.dispatchEvent(keydown('a', { altKey: true }));
    window.dispatchEvent(new Event('blur'));
    expect(keymap.modifiers).toBe('');
    stop();
  });
});
