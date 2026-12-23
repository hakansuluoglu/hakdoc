import type * as O from 'obsidian';
import type * as I from '../internal';
import { Component } from '../base/component';
import { Scope, keymapContext } from '../base/keymap';
import { setIcon } from '../icons/icons';
import { isPhone, keymapOf, overlayDocument, setContent } from './dom-util';
import { pushOverlay, removeOverlay } from './overlay-stack';
import { placeDropdown, viewportSize } from './position';
import { enableSheetDrag } from './sheet';

/** Pause before a hovered row opens (or another row closes) a submenu. */
const SUBMENU_DELAY = 200;

/** The root menu on screen. A new root menu replaces it. */
let openRootMenu: Menu | null = null;
const eventMenus = new WeakMap<Event, Menu>();

/**
 * A context menu: `div.menu` > `.menu-grabber` + `.menu-scroll` > (`.menu-group` > `.menu-item`…)
 * separated by `.menu-separator`, a direct child of `body` [DC §7.5]. On the phone profile it is a
 * bottom sheet (`mod-sheet`) over a `.suggestion-bg` backdrop [DC §9]. A submenu is a second
 * `.menu` next to its parent.
 */
export class Menu extends Component implements O.Menu, I.MenuInternal {
  /** `div.menu`. */
  dom: HTMLElement;
  /** `div.menu-grabber`: the drag handle of the sheet form. */
  grabberEl: HTMLElement;
  /** `div.menu-scroll`. */
  scrollEl: HTMLElement;
  /** Items and separators in the order they were added. */
  items: Array<MenuItem | MenuSeparator>;
  /** Section ids in display order. Items without a section are in `''`, which goes last unless listed. */
  sections: string[];
  /** Keys while the menu is the top one: arrows, Enter, Escape, Home, End. */
  scope: Scope;
  /** The menu this one is a submenu of. */
  parentMenu: Menu | null;
  /** The submenu that is open, if any. */
  currentSubmenu: Menu | null;
  /** The highlighted item (`.selected`). */
  selectedItem: MenuItem | null;
  useNativeMenu: boolean;
  /** Carries `has-active-menu` while the menu is shown. */
  parentEl: HTMLElement | null;
  /** `div.suggestion-bg`: the backdrop of the sheet form, while shown. */
  bgEl: HTMLElement | null;
  private hideCallbacks: Array<() => unknown>;
  private teardown: Array<() => void>;
  private submenuTimer: number | null;
  private shown: boolean;
  /** Set once the menu was shown, so `Menu.forEvent` does not show it a second time. */
  private everShown: boolean;

  constructor() {
    super();
    this.dom = createDiv({ cls: 'menu', attr: { role: 'menu' } });
    this.grabberEl = this.dom.createDiv('menu-grabber');
    this.scrollEl = this.dom.createDiv('menu-scroll');
    this.items = [];
    this.sections = [];
    this.scope = new Scope();
    this.parentMenu = null;
    this.currentSubmenu = null;
    this.selectedItem = null;
    this.useNativeMenu = false;
    this.parentEl = null;
    this.bgEl = null;
    this.hideCallbacks = [];
    this.teardown = [];
    this.submenuTimer = null;
    this.shown = false;
    this.everShown = false;

    const key = (name: string, run: (evt: KeyboardEvent) => void): void => {
      this.scope.register([], name, (evt) => {
        run(evt);
        return false;
      });
    };
    key('ArrowDown', () => this.moveSelection(1));
    key('ArrowUp', () => this.moveSelection(-1));
    key('Home', () => this.select(this.selectable()[0] ?? null));
    key('End', () => this.select(this.selectable().at(-1) ?? null));
    key('Enter', (evt) => {
      if (this.selectedItem) this.activate(this.selectedItem, evt);
    });
    key('ArrowRight', () => {
      if (this.selectedItem?.submenu) this.openSubmenu(this.selectedItem, true);
    });
    key('ArrowLeft', () => {
      if (this.parentMenu) this.hide();
    });
    key('Escape', () => {
      this.hide();
    });
    // The menu never has the focus, so every other key would act on whatever does (the editor
    // under a context menu). They are swallowed; combinations with Ctrl or Cmd are left alone.
    this.scope.register(null, null, (evt) => {
      if (evt.ctrlKey || evt.metaKey) return;
      return false;
    });

    this.dom.on('click', '.menu-item', (evt, el) => {
      const item = this.itemOf(el);
      if (item) this.activate(item, evt);
    });
    this.dom.on('mousemove', '.menu-item', (_evt, el) => this.onItemHover(this.itemOf(el)));
    this.dom.addEventListener('mouseleave', () => {
      // On the way to an open submenu the pointer may cross other rows; the submenu's own row wins.
      this.clearSubmenuTimer();
      const opener = this.currentSubmenu ? this.items.find((item) => item instanceof MenuItem && item.submenu === this.currentSubmenu) : null;
      this.select(opener instanceof MenuItem ? opener : null);
    });
    // The menu never takes the focus (the editor keeps its selection) and has no native menu of its own.
    this.dom.addEventListener('mousedown', (evt) => evt.preventDefault());
    this.dom.addEventListener('contextmenu', (evt) => evt.preventDefault());
  }

  setNoIcon(): this {
    this.dom.addClass('mod-no-icon');
    return this;
  }

  setUseNativeMenu(useNativeMenu: boolean): this {
    // There is no native menu in a browser; the flag is kept for code that reads it back.
    this.useNativeMenu = useNativeMenu;
    return this;
  }

  addItem(cb: (item: O.MenuItem) => any): this {
    const item = new MenuItem(this);
    this.items.push(item);
    cb(item);
    return this;
  }

  addSeparator(): this {
    this.items.push(new MenuSeparator(this));
    return this;
  }

  /** Appends section ids to the display order; ids already listed keep their place. */
  addSections(sections: string[]): this {
    for (const section of sections) {
      if (!this.sections.includes(section)) this.sections.push(section);
    }
    return this;
  }

  setParentElement(el: HTMLElement): this {
    this.parentEl = el;
    return this;
  }

  showAtMouseEvent(evt: MouseEvent): this {
    // Plugins show their menu from a `contextmenu` listener without cancelling the event; in a
    // browser that would put the native menu on top of this one.
    if (evt.type === 'contextmenu') evt.preventDefault();
    const doc = (evt.target instanceof Node ? evt.target.ownerDocument : null) ?? undefined;
    return this.showAtPosition({ x: evt.clientX, y: evt.clientY }, doc);
  }

  showAtPosition(position: O.MenuPositionDef, doc?: Document): this {
    return this.show(position, doc ?? overlayDocument(), position.y);
  }

  onHistoryBack(): void {
    this.hide();
  }

  hide(): this {
    if (!this.shown) return this;
    this.shown = false;
    removeOverlay(this);
    this.currentSubmenu?.hide();
    this.clearSubmenuTimer();
    for (const stop of this.teardown.splice(0)) stop();
    this.dom.detach();
    this.dom.style.transform = '';
    this.bgEl?.detach();
    this.bgEl = null;
    this.select(null);
    this.parentEl?.removeClass('has-active-menu');
    if (this.parentMenu) {
      if (this.parentMenu.currentSubmenu === this) this.parentMenu.currentSubmenu = null;
      this.parentMenu.dom.style.display = '';
    } else if (openRootMenu === this) {
      openRootMenu = null;
    }
    this.unload();
    for (const callback of this.hideCallbacks.slice()) {
      try {
        callback();
      } catch (error) {
        console.error(error);
      }
    }
    return this;
  }

  close(): void {
    this.hide();
  }

  onHide(callback: () => any): void {
    this.hideCallbacks.push(callback);
  }

  /**
   * The menu that belongs to a pointer event: the first caller creates it, later callers for the
   * same event get the same one and add their items to it. It shows itself at the event's position
   * once the event has been dispatched, unless a caller already showed it.
   */
  static forEvent(evt: PointerEvent | MouseEvent): Menu {
    const existing = eventMenus.get(evt);
    if (existing) return existing;
    const menu = new Menu();
    eventMenus.set(evt, menu);
    if (evt.type === 'contextmenu') evt.preventDefault();
    setTimeout(() => {
      if (!menu.everShown) menu.showAtMouseEvent(evt);
    }, 0);
    return menu;
  }

  // -------------------------------------------------------------------------------------------

  /** The outermost menu of a submenu chain. */
  private rootMenu(): Menu {
    let menu: Menu = this;
    while (menu.parentMenu) menu = menu.parentMenu;
    return menu;
  }

  private itemOf(el: Element): MenuItem | null {
    for (const item of this.items) {
      if (item instanceof MenuItem && item.dom === el) return item;
    }
    return null;
  }

  /** Items the keyboard can land on, in display order. */
  private selectable(): MenuItem[] {
    const out: MenuItem[] = [];
    for (const el of Array.from(this.scrollEl.querySelectorAll('.menu-item'))) {
      const item = this.itemOf(el);
      if (item && !item.disabled && !item.isLabel) out.push(item);
    }
    return out;
  }

  private select(item: MenuItem | null): void {
    if (this.selectedItem === item) return;
    this.selectedItem?.dom.removeClass('selected');
    this.selectedItem = item;
    if (!item) return;
    item.dom.addClass('selected');
  }

  private moveSelection(step: 1 | -1): void {
    const items = this.selectable();
    if (items.length === 0) return;
    const index = this.selectedItem ? items.indexOf(this.selectedItem) : -1;
    const next = index === -1 ? (step === 1 ? 0 : items.length - 1) : (index + step + items.length) % items.length;
    const item = items[next] as MenuItem;
    this.select(item);
    item.dom.scrollIntoView({ block: 'nearest' });
  }

  private onItemHover(item: MenuItem | null): void {
    if (!item || item.isLabel || item.disabled) {
      this.select(null);
      return;
    }
    if (this.selectedItem === item) return;
    this.select(item);
    this.clearSubmenuTimer();
    // Resting on a row opens its submenu, and closes the one another row had open.
    this.submenuTimer = window.setTimeout(() => {
      this.submenuTimer = null;
      if (this.selectedItem !== item || !this.shown) return;
      if (item.submenu) this.openSubmenu(item, false);
      else this.currentSubmenu?.hide();
    }, SUBMENU_DELAY);
  }

  private clearSubmenuTimer(): void {
    if (this.submenuTimer === null) return;
    clearTimeout(this.submenuTimer);
    this.submenuTimer = null;
  }

  /** What a click or Enter on an item does. */
  private activate(item: MenuItem, evt: MouseEvent | KeyboardEvent): void {
    if (item.disabled || item.isLabel) return;
    if (item.submenu) {
      this.select(item);
      this.openSubmenu(item, evt.type.startsWith('key'));
      return;
    }
    // The whole chain goes first: callbacks open modals and menus of their own.
    this.rootMenu().hide();
    item.callback?.(evt);
  }

  private openSubmenu(item: MenuItem, selectFirst: boolean): void {
    const submenu = item.submenu;
    if (!submenu) return;
    if (this.currentSubmenu === submenu && submenu.shown) return;
    this.currentSubmenu?.hide();
    this.clearSubmenuTimer();
    const rect = item.dom.getBoundingClientRect();
    const doc = this.dom.ownerDocument;
    submenu.parentMenu = this;
    submenu.show({ x: rect.left, y: rect.top, width: rect.width, overlap: false }, doc, rect.bottom);
    if (!submenu.shown) return;
    this.currentSubmenu = submenu;
    // A sheet replaces its parent on screen instead of sitting beside it.
    if (submenu.dom.hasClass('mod-sheet')) this.dom.style.display = 'none';
    if (selectFirst) submenu.moveSelection(1);
  }

  private show(position: O.MenuPositionDef, doc: Document, flipY: number): this {
    if (this.shown) this.hide();
    this.render();
    this.everShown = true;
    if (!this.scrollEl.hasChildNodes()) return this;
    const root = !this.parentMenu;
    if (root) {
      openRootMenu?.hide();
      openRootMenu = this;
    }
    const win = doc.defaultView ?? window;
    const sheet = isPhone();
    this.shown = true;
    pushOverlay(this);
    this.dom.toggleClass('mod-sheet', sheet);
    if (sheet && root) {
      this.bgEl = doc.body.createDiv('suggestion-bg');
      // On `click`, not on the press: a backdrop that vanished on `pointerdown` would hand the
      // rest of the tap to whatever lies beneath it.
      this.bgEl.addEventListener('click', () => this.hide());
    }
    doc.body.appendChild(this.dom);
    this.parentEl?.addClass('has-active-menu');

    if (sheet) {
      this.dom.style.left = '';
      this.dom.style.top = '';
      this.teardown.push(enableSheetDrag({ sheetEl: this.dom, handleEl: this.grabberEl, scrollEl: this.scrollEl, onDismiss: () => this.hide() }));
    } else {
      this.place(position, win, flipY);
    }

    const keymap = keymapOf();
    if (keymap) {
      keymap.pushScope(this.scope);
      this.teardown.push(() => keymap.popScope(this.scope));
    } else {
      // No app (unit tests, early boot): the menu listens for its keys itself.
      const onKey = (evt: KeyboardEvent): void => {
        if (!this.currentSubmenu) this.scope.handleKey(evt, keymapContext(evt));
      };
      doc.addEventListener('keydown', onKey, true);
      this.teardown.push(() => doc.removeEventListener('keydown', onKey, true));
    }

    if (root) {
      const onPress = (evt: Event): void => {
        const target = evt.target;
        if (target instanceof Node && (this.containsNode(target) || this.bgEl?.contains(target))) return;
        this.hide();
      };
      const hide = (): void => {
        this.hide();
      };
      doc.addEventListener('pointerdown', onPress, true);
      win.addEventListener('blur', hide);
      win.addEventListener('resize', hide);
      this.teardown.push(() => {
        doc.removeEventListener('pointerdown', onPress, true);
        win.removeEventListener('blur', hide);
        win.removeEventListener('resize', hide);
      });
    }
    this.load();
    return this;
  }

  /** Whether the node is inside this menu or one of its open submenus. */
  private containsNode(node: Node): boolean {
    return this.dom.contains(node) || Boolean(this.currentSubmenu?.containsNode(node));
  }

  /**
   * Puts the menu at the position, inside the viewport. `x`..`x + width` is the element the menu
   * belongs to: the menu opens beside it, or over it with `overlap`, towards the right unless
   * `left` is set or there is no room. Without room below it opens upwards from `flipY`.
   */
  private place(position: O.MenuPositionDef, win: Window, flipY: number): void {
    const style = this.dom.style;
    style.left = '0px';
    style.top = '0px';
    const rect = this.dom.getBoundingClientRect();
    const width = position.width ?? 0;
    const placed = placeDropdown(
      {
        x: position.overlap ? position.x : position.x + width,
        flipX: position.overlap ? position.x + width : position.x,
        y: position.y,
        flipY,
        preferLeft: Boolean(position.left),
      },
      { width: rect.width, height: rect.height },
      viewportSize(win),
    );
    style.left = `${placed.left}px`;
    style.top = `${placed.top}px`;
  }

  /**
   * Rebuilds `.menu-scroll`: sections in order, each split into groups at its separators, a
   * `.menu-separator` between any two groups. Empty groups and sections leave nothing behind.
   */
  private render(): void {
    this.scrollEl.empty();
    const order = this.sections.slice();
    if (!order.includes('')) order.push('');
    for (const entry of this.items) {
      if (!order.includes(entry.section)) order.push(entry.section);
    }
    const groups: MenuItem[][] = [];
    for (const section of order) {
      let group: MenuItem[] = [];
      for (const entry of this.items) {
        if (entry.section !== section) continue;
        if (entry instanceof MenuItem) {
          group.push(entry);
        } else if (group.length > 0) {
          groups.push(group);
          group = [];
        }
      }
      if (group.length > 0) groups.push(group);
    }
    groups.forEach((group, index) => {
      if (index > 0) this.scrollEl.createDiv({ cls: 'menu-separator', attr: { role: 'separator' } });
      const groupEl = this.scrollEl.createDiv('menu-group');
      for (const item of group) groupEl.appendChild(item.dom);
    });
  }
}

export class MenuItem implements O.MenuItem, I.MenuItemInternal {
  menu: Menu;
  /** `div.menu-item`. */
  dom: HTMLElement;
  /** `div.menu-item-icon`: always present, empty without an icon. */
  iconEl: HTMLElement;
  /** `div.menu-item-title`. */
  titleEl: HTMLElement;
  /** `div.menu-item-icon.mod-checked`, present while checked. */
  checkIconEl: HTMLElement | null;
  /** The menu opened from this item, after `setSubmenu()`. */
  submenu: Menu | null;
  section: string;
  disabled: boolean;
  isLabel: boolean;
  checked: boolean | null;
  callback: ((evt: MouseEvent | KeyboardEvent) => unknown) | null;

  // Private in the official typings: `Menu.addItem` is the way to get one.
  constructor(menu: Menu) {
    this.menu = menu;
    this.dom = createDiv({ cls: 'menu-item tappable', attr: { role: 'menuitem' } });
    this.iconEl = this.dom.createDiv('menu-item-icon');
    this.titleEl = this.dom.createDiv('menu-item-title');
    this.checkIconEl = null;
    this.submenu = null;
    this.section = '';
    this.disabled = false;
    this.isLabel = false;
    this.checked = null;
    this.callback = null;
  }

  setTitle(title: string | DocumentFragment): this {
    setContent(this.titleEl, title);
    return this;
  }

  setIcon(icon: O.IconName | null): this {
    this.iconEl.empty();
    if (icon) setIcon(this.iconEl, icon);
    return this;
  }

  setChecked(checked: boolean | null): this {
    this.checked = checked;
    const on = checked === true;
    this.dom.toggleClass('mod-checked', on);
    if (checked === null) {
      this.dom.setAttribute('role', 'menuitem');
      this.dom.removeAttribute('aria-checked');
    } else {
      this.dom.setAttribute('role', 'menuitemcheckbox');
      this.dom.setAttribute('aria-checked', String(on));
    }
    if (on && !this.checkIconEl) {
      this.checkIconEl = createDiv('menu-item-icon mod-checked');
      setIcon(this.checkIconEl, 'lucide-check');
      this.titleEl.after(this.checkIconEl);
    } else if (!on && this.checkIconEl) {
      this.checkIconEl.remove();
      this.checkIconEl = null;
    }
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    this.dom.toggleClass('is-disabled', disabled);
    if (disabled) this.dom.setAttribute('aria-disabled', 'true');
    else this.dom.removeAttribute('aria-disabled');
    return this;
  }

  setWarning(isWarning: boolean): this {
    this.dom.toggleClass('is-warning', isWarning);
    return this;
  }

  setIsLabel(isLabel: boolean): this {
    this.isLabel = isLabel;
    this.dom.toggleClass('is-label', isLabel);
    // A label is not a target: no touch feedback [DC §7.5].
    this.dom.toggleClass('tappable', !isLabel);
    return this;
  }

  onClick(callback: (evt: MouseEvent | KeyboardEvent) => any): this {
    this.callback = callback;
    return this;
  }

  setSection(section: string): this {
    this.section = section;
    this.dom.setAttribute('data-section', section);
    if (!this.menu.sections.includes(section)) this.menu.sections.push(section);
    return this;
  }

  /**
   * Turns the item into the opener of a submenu and returns that menu. Not in the typings; Kanban
   * fills the returned menu and Copilot reads it back from `item.submenu`.
   */
  setSubmenu(): Menu {
    if (!this.submenu) {
      this.submenu = new Menu();
      this.submenu.parentMenu = this.menu;
      this.dom.addClass('has-submenu');
      this.dom.setAttribute('aria-haspopup', 'menu');
      const arrow = this.dom.createDiv({ cls: 'menu-item-icon mod-submenu', attr: { 'aria-hidden': 'true' } });
      setIcon(arrow, 'lucide-chevron-right');
    }
    return this.submenu;
  }
}

export class MenuSeparator implements O.MenuSeparator {
  menu: Menu;
  /** The section of the item it was added after: the separator stays with that item's section. */
  section: string;

  constructor(menu: Menu) {
    this.menu = menu;
    this.section = menu.items.at(-1)?.section ?? '';
  }
}
