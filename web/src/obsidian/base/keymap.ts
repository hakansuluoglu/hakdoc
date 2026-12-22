// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export class Keymap implements O.Keymap {
  pushScope(scope: O.Scope): void {
    throw notImplemented('Keymap.pushScope');
  }
  popScope(scope: O.Scope): void {
    throw notImplemented('Keymap.popScope');
  }
  static isModifier(evt: MouseEvent | TouchEvent | KeyboardEvent, modifier: O.Modifier): boolean {
    throw notImplemented('Keymap.isModifier');
  }
  static isModEvent(evt?: O.UserEvent | null): O.PaneType | boolean {
    throw notImplemented('Keymap.isModEvent');
  }
}

export class Scope implements O.Scope {
  constructor(parent?: O.Scope) {}
  register(modifiers: O.Modifier[] | null, key: string | null, func: O.KeymapEventListener): O.KeymapEventHandler {
    throw notImplemented('Scope.register');
  }
  unregister(handler: O.KeymapEventHandler): void {
    throw notImplemented('Scope.unregister');
  }
}
