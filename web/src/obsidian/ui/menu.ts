// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { Component } from '../base/component';
import { notImplemented } from '../not-implemented';

export class Menu extends Component implements O.Menu {
  constructor() {
    super();
  }
  setNoIcon(): this {
    throw notImplemented('Menu.setNoIcon');
  }
  setUseNativeMenu(useNativeMenu: boolean): this {
    throw notImplemented('Menu.setUseNativeMenu');
  }
  addItem(cb: (item: O.MenuItem) => any): this {
    throw notImplemented('Menu.addItem');
  }
  addSeparator(): this {
    throw notImplemented('Menu.addSeparator');
  }
  setParentElement(el: HTMLElement): this {
    throw notImplemented('Menu.setParentElement');
  }
  showAtMouseEvent(evt: MouseEvent): this {
    throw notImplemented('Menu.showAtMouseEvent');
  }
  showAtPosition(position: O.MenuPositionDef, doc?: Document): this {
    throw notImplemented('Menu.showAtPosition');
  }
  onHistoryBack(): void {
    throw notImplemented('Menu.onHistoryBack');
  }
  hide(): this {
    throw notImplemented('Menu.hide');
  }
  close(): void {
    throw notImplemented('Menu.close');
  }
  onHide(callback: () => any): void {
    throw notImplemented('Menu.onHide');
  }
  static forEvent(evt: PointerEvent | MouseEvent): O.Menu {
    throw notImplemented('Menu.forEvent');
  }
}

export class MenuItem implements O.MenuItem {
  // private in the official typings
  constructor() {}
  setTitle(title: string | DocumentFragment): this {
    throw notImplemented('MenuItem.setTitle');
  }
  setIcon(icon: O.IconName | null): this {
    throw notImplemented('MenuItem.setIcon');
  }
  setChecked(checked: boolean | null): this {
    throw notImplemented('MenuItem.setChecked');
  }
  setDisabled(disabled: boolean): this {
    throw notImplemented('MenuItem.setDisabled');
  }
  setWarning(isWarning: boolean): this {
    throw notImplemented('MenuItem.setWarning');
  }
  setIsLabel(isLabel: boolean): this {
    throw notImplemented('MenuItem.setIsLabel');
  }
  onClick(callback: (evt: MouseEvent | KeyboardEvent) => any): this {
    throw notImplemented('MenuItem.onClick');
  }
  setSection(section: string): this {
    throw notImplemented('MenuItem.setSection');
  }
}

export class MenuSeparator implements O.MenuSeparator {}
