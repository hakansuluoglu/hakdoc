// Helpers for ui/'s own unit tests: a minimal app with a real scope stack, and key presses.
import type * as O from 'obsidian';
import { Keymap, Scope } from '../base/keymap';

export interface FakeApp {
  app: O.App;
  scope: Scope;
  keymap: Keymap;
  /** Stops the key listener. */
  stop: () => void;
}

/** An object with what the overlays read from `app` (`scope`, `keymap`), listening on `window`. */
export function fakeApp(extra: Record<string, unknown> = {}): FakeApp {
  const scope = new Scope();
  const keymap = new Keymap(scope);
  const stop = keymap.listen(window);
  const app = { scope, keymap, ...extra } as unknown as O.App;
  return { app, scope, keymap, stop };
}

/** Dispatches a `keydown` the way a real key press arrives: on the focused element, bubbling. */
export function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const evt = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  const active = document.activeElement;
  (active && active !== document.documentElement ? active : document.body).dispatchEvent(evt);
  return evt;
}

/** The class names of an element, in order. */
export function classes(el: Element): string[] {
  return Array.from(el.classList);
}

/** A structural summary of a subtree: `tag.class.class` per element, children indented; icons are leaves. */
export function tree(el: Element, depth: number = 0): string {
  const name = [el.tagName.toLowerCase(), ...classes(el)].join('.');
  const lines = ['  '.repeat(depth) + name];
  // The drawing inside an icon is not structure.
  if (el.tagName.toLowerCase() === 'svg') return lines.join('\n');
  for (const child of Array.from(el.children)) lines.push(tree(child, depth + 1));
  return lines.join('\n');
}
