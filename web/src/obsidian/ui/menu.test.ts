import type * as O from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Component } from '../base/component';
import { Platform } from '../base/platform';
import { Menu, MenuItem, MenuSeparator } from './menu';
import { fakeApp, press, tree, type FakeApp } from './testing';

let fake: FakeApp;
const savedPhone = Platform.isPhone;
beforeEach(() => {
  fake = fakeApp();
  (window as unknown as { app?: O.App }).app = fake.app;
  Platform.isPhone = false;
});
afterEach(() => {
  fake.stop();
  delete (window as unknown as { app?: O.App }).app;
  Platform.isPhone = savedPhone;
  vi.useRealTimers();
  document.body.empty();
});

const titles = (menu: Menu): string[] => Array.from(menu.dom.querySelectorAll('.menu-item-title'), (el) => el.textContent ?? '');
/** `a b | c` : groups separated by separators, as rendered. */
const layout = (menu: Menu): string =>
  Array.from(menu.scrollEl.children, (el) =>
    el.classList.contains('menu-separator') ? '|' : Array.from(el.querySelectorAll('.menu-item-title'), (t) => t.textContent).join(' '),
  ).join(' ');

function simple(...names: string[]): Menu {
  const menu = new Menu();
  for (const name of names) {
    if (name === '-') menu.addSeparator();
    else menu.addItem((item) => item.setTitle(name));
  }
  return menu;
}

describe('Menu structure', () => {
  it('is a Component with the tree of DC §7.5', () => {
    const menu = new Menu();
    expect(menu).toBeInstanceOf(Component);
    menu.addItem((item) => item.setTitle('Open').setIcon('lucide-file'));
    menu.addItem((item) => item.setTitle('Plain'));
    menu.showAtPosition({ x: 10, y: 20 });
    expect(menu.dom.parentElement).toBe(document.body);
    expect(tree(menu.dom)).toBe(
      [
        'div.menu',
        '  div.menu-grabber',
        '  div.menu-scroll',
        '    div.menu-group',
        '      div.menu-item.tappable',
        '        div.menu-item-icon',
        '          svg.svg-icon.lucide-file',
        '        div.menu-item-title',
        '      div.menu-item.tappable',
        '        div.menu-item-icon',
        '        div.menu-item-title',
      ].join('\n'),
    );
    expect(menu.dom.style.left).not.toBe('');
    expect(menu.dom.style.top).not.toBe('');
  });

  it('addItem hands out a MenuItem and chains; item setters chain', () => {
    const menu = new Menu();
    let seen: O.MenuItem | null = null;
    expect(
      menu.addItem((item) => {
        seen = item;
        expect(item.setTitle('a').setIcon(null).setChecked(null).setDisabled(false).setWarning(false).setIsLabel(false).onClick(() => {}).setSection('x')).toBe(item);
      }),
    ).toBe(menu);
    expect(seen).toBeInstanceOf(MenuItem);
    expect(menu.addSeparator()).toBe(menu);
    expect(menu.items[1]).toBeInstanceOf(MenuSeparator);
    expect(menu.setNoIcon()).toBe(menu);
    expect(menu.dom.classList.contains('mod-no-icon')).toBe(true);
    expect(menu.setUseNativeMenu(true)).toBe(menu);
  });

  it('item states map to the documented classes and children', () => {
    const menu = new Menu();
    const fragment = createFragment((f) => f.createEl('strong', { text: 'bar' }));
    menu.addItem((item) => item.setTitle(fragment).setChecked(true).setWarning(true).setDisabled(true));
    menu.addItem((item) => item.setTitle('Label').setIsLabel(true));
    menu.addItem((item) => item.setTitle('In section').setSection('danger'));
    menu.showAtPosition({ x: 0, y: 0 });
    // The named section is displayed first; pick the rows by title.
    const row = (title: string): HTMLElement | undefined =>
      (Array.from(menu.dom.querySelectorAll('.menu-item')) as HTMLElement[]).find((el) => el.textContent === title);
    const [checked, label, sectioned] = [row('bar'), row('Label'), row('In section')];
    expect(checked?.className).toBe('menu-item tappable mod-checked is-warning is-disabled');
    expect(checked?.querySelector('.menu-item-title')?.innerHTML).toBe('<strong>bar</strong>');
    expect(tree(checked as Element)).toBe(
      [
        'div.menu-item.tappable.mod-checked.is-warning.is-disabled',
        '  div.menu-item-icon',
        '  div.menu-item-title',
        '    strong',
        '  div.menu-item-icon.mod-checked',
        '    svg.svg-icon.lucide-check',
      ].join('\n'),
    );
    // A label is not a touch target.
    expect(label?.className).toBe('menu-item is-label');
    expect(sectioned?.getAttribute('data-section')).toBe('danger');
    expect(checked?.hasAttribute('data-section')).toBe(false);
  });

  it('setChecked(false) and setIcon(null) take the marks away again', () => {
    const menu = new Menu();
    let item!: MenuItem;
    menu.addItem((i) => (item = i as MenuItem).setTitle('x').setIcon('lucide-file').setChecked(true));
    item.setChecked(false).setIcon(null);
    expect(tree(item.dom)).toBe('div.menu-item.tappable\n  div.menu-item-icon\n  div.menu-item-title');
  });
});

describe('Menu sections and separators', () => {
  it('separators split groups; leading, trailing and doubled ones leave nothing', () => {
    const menu = simple('-', 'a', 'b', '-', '-', 'c', '-');
    menu.showAtPosition({ x: 0, y: 0 });
    expect(layout(menu)).toBe('a b | c');
  });

  it('named sections come in first-use order, the default section last', () => {
    const menu = new Menu();
    menu.addItem((item) => item.setTitle('plain1'));
    menu.addItem((item) => item.setTitle('danger1').setSection('danger'));
    menu.addItem((item) => item.setTitle('open1').setSection('open'));
    menu.addItem((item) => item.setTitle('plain2'));
    menu.addItem((item) => item.setTitle('danger2').setSection('danger'));
    menu.showAtPosition({ x: 0, y: 0 });
    expect(layout(menu)).toBe('danger1 danger2 | open1 | plain1 plain2');
  });

  it('addSections fixes the order, the default section included (the Kanban call)', () => {
    const menu = new Menu();
    expect(menu.addSections(['title', 'open', 'action', 'view', 'info', '', 'danger'])).toBe(menu);
    menu.addItem((item) => item.setTitle('delete').setSection('danger'));
    menu.addItem((item) => item.setTitle('plain'));
    menu.addItem((item) => item.setTitle('copy').setSection('action'));
    menu.addItem((item) => item.setTitle('new tab').setSection('open'));
    menu.addItem((item) => item.setTitle('unknown').setSection('zzz'));
    menu.showAtPosition({ x: 0, y: 0 });
    expect(layout(menu)).toBe('new tab | copy | plain | delete | unknown');
    // Listing a section twice does not move it.
    menu.addSections(['danger', 'title']);
    expect(menu.sections.slice(0, 7)).toEqual(['title', 'open', 'action', 'view', 'info', '', 'danger']);
  });

  it('a separator stays with the section of the item before it', () => {
    const menu = new Menu();
    menu.addItem((item) => item.setTitle('a1').setSection('a'));
    menu.addSeparator();
    menu.addItem((item) => item.setTitle('a2').setSection('a'));
    menu.addItem((item) => item.setTitle('b1').setSection('b'));
    menu.showAtPosition({ x: 0, y: 0 });
    expect(layout(menu)).toBe('a1 | a2 | b1');
  });

  it('an empty menu shows nothing', () => {
    const menu = new Menu();
    menu.showAtPosition({ x: 0, y: 0 });
    expect(document.body.querySelector('.menu')).toBeNull();
  });
});

describe('Menu showing and hiding', () => {
  it('click runs the callback after the menu is gone; hide callbacks run; the component loads and unloads', () => {
    const order: string[] = [];
    const menu = new Menu();
    menu.addItem((item) =>
      item.setTitle('Go').onClick((evt) => {
        order.push(`click:${evt.type}:${String(menu.dom.isConnected)}`);
      }),
    );
    menu.onHide(() => order.push('hide'));
    menu.register(() => order.push('cleanup'));
    menu.showAtPosition({ x: 5, y: 5 });
    expect(menu._loaded).toBe(true);
    (menu.dom.querySelector('.menu-item') as HTMLElement).click();
    expect(order).toEqual(['cleanup', 'hide', 'click:click:false']);
    expect(menu._loaded).toBe(false);
    expect(document.body.querySelector('.menu')).toBeNull();
  });

  it('disabled items and labels do nothing and keep the menu open', () => {
    const onClick = vi.fn();
    const menu = new Menu();
    menu.addItem((item) => item.setTitle('Off').setDisabled(true).onClick(onClick));
    menu.addItem((item) => item.setTitle('Label').setIsLabel(true).onClick(onClick));
    menu.showAtPosition({ x: 0, y: 0 });
    for (const el of Array.from(menu.dom.querySelectorAll('.menu-item'))) (el as HTMLElement).click();
    expect(onClick).not.toHaveBeenCalled();
    expect(menu.dom.isConnected).toBe(true);
  });

  it('a press outside, Escape, close() and onHistoryBack() hide it; a press inside does not', () => {
    const outside = document.body.createDiv();
    const menu = simple('a');
    const hidden = vi.fn();
    menu.onHide(hidden);

    menu.showAtPosition({ x: 0, y: 0 });
    menu.dom.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(menu.dom.isConnected).toBe(true);
    outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(menu.dom.isConnected).toBe(false);
    expect(hidden).toHaveBeenCalledTimes(1);

    menu.showAtPosition({ x: 0, y: 0 });
    expect(press('Escape').defaultPrevented).toBe(true);
    expect(menu.dom.isConnected).toBe(false);

    menu.showAtPosition({ x: 0, y: 0 });
    menu.close();
    expect(menu.dom.isConnected).toBe(false);
    menu.showAtPosition({ x: 0, y: 0 });
    menu.onHistoryBack();
    expect(menu.dom.isConnected).toBe(false);
    expect(hidden).toHaveBeenCalledTimes(4);
    // Hiding a hidden menu is silent.
    expect(menu.hide()).toBe(menu);
    expect(hidden).toHaveBeenCalledTimes(4);
  });

  it('the menu scope is on the keymap only while shown', () => {
    const menu = simple('a');
    menu.showAtPosition({ x: 0, y: 0 });
    expect(fake.keymap.scope).toBe(menu.scope);
    menu.hide();
    expect(fake.keymap.scope).toBe(fake.scope);
  });

  it('a second root menu replaces the first', () => {
    const first = simple('a');
    const second = simple('b');
    first.showAtPosition({ x: 0, y: 0 });
    second.showAtPosition({ x: 0, y: 0 });
    expect(first.dom.isConnected).toBe(false);
    expect(document.body.querySelectorAll('.menu').length).toBe(1);
  });

  it('showAtMouseEvent uses the pointer position and cancels a contextmenu event', () => {
    const menu = simple('a');
    const evt = new MouseEvent('contextmenu', { clientX: 40, clientY: 50, bubbles: true, cancelable: true });
    document.body.dispatchEvent(evt);
    expect(menu.showAtMouseEvent(evt)).toBe(menu);
    expect(evt.defaultPrevented).toBe(true);
    expect(menu.dom.isConnected).toBe(true);
    // A click event keeps its default: plugins open menus from clicks on ordinary controls.
    const click = new MouseEvent('click', { clientX: 1, clientY: 1, cancelable: true });
    simple('b').showAtMouseEvent(click);
    expect(click.defaultPrevented).toBe(false);
  });

  it('setParentElement marks the element while the menu is shown', () => {
    const button = document.body.createEl('button');
    const menu = simple('a');
    expect(menu.setParentElement(button)).toBe(menu);
    menu.showAtPosition({ x: 0, y: 0 });
    expect(button.classList.contains('has-active-menu')).toBe(true);
    menu.hide();
    expect(button.classList.contains('has-active-menu')).toBe(false);
  });

  it('works without a global app: the menu listens for its own keys', () => {
    delete (window as unknown as { app?: O.App }).app;
    const onClick = vi.fn();
    const menu = new Menu();
    menu.addItem((item) => item.setTitle('a').onClick(onClick));
    menu.showAtPosition({ x: 0, y: 0 });
    press('ArrowDown');
    press('Enter');
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(menu.dom.isConnected).toBe(false);
  });

  it('Menu.forEvent gives every caller of one event the same menu and shows it once the event is done', () => {
    vi.useFakeTimers();
    const evt = new MouseEvent('contextmenu', { clientX: 3, clientY: 4, cancelable: true });
    const menu = Menu.forEvent(evt);
    expect(menu).toBeInstanceOf(Menu);
    expect(Menu.forEvent(evt)).toBe(menu);
    expect(Menu.forEvent(new MouseEvent('contextmenu'))).not.toBe(menu);
    menu.addItem((item) => item.setTitle('one'));
    Menu.forEvent(evt).addItem((item) => item.setTitle('two'));
    expect(menu.dom.isConnected).toBe(false);
    vi.runAllTimers();
    expect(menu.dom.isConnected).toBe(true);
    expect(titles(menu)).toEqual(['one', 'two']);
    expect(evt.defaultPrevented).toBe(true);
    menu.hide();

    // A caller that shows the menu itself is not overridden.
    const other = new MouseEvent('contextmenu', { cancelable: true });
    const shown = Menu.forEvent(other);
    shown.addItem((item) => item.setTitle('x'));
    shown.showAtPosition({ x: 1, y: 1 });
    shown.hide();
    vi.runAllTimers();
    expect(shown.dom.isConnected).toBe(false);
  });
});

describe('Menu keyboard', () => {
  it('arrows move the highlight over usable items only and wrap; Home and End jump', () => {
    const menu = new Menu();
    menu.addItem((item) => item.setTitle('a'));
    menu.addItem((item) => item.setTitle('off').setDisabled(true));
    menu.addItem((item) => item.setTitle('label').setIsLabel(true));
    menu.addSeparator();
    menu.addItem((item) => item.setTitle('b'));
    menu.addItem((item) => item.setTitle('c'));
    menu.showAtPosition({ x: 0, y: 0 });
    const selected = (): string[] => Array.from(menu.dom.querySelectorAll('.menu-item.selected .menu-item-title'), (el) => el.textContent ?? '');
    expect(selected()).toEqual([]);
    expect(press('ArrowDown').defaultPrevented).toBe(true);
    expect(selected()).toEqual(['a']);
    press('ArrowDown');
    expect(selected()).toEqual(['b']);
    press('ArrowDown');
    press('ArrowDown');
    expect(selected()).toEqual(['a']);
    press('ArrowUp');
    expect(selected()).toEqual(['c']);
    press('Home');
    expect(selected()).toEqual(['a']);
    press('End');
    expect(selected()).toEqual(['c']);
  });

  it('Enter activates the highlighted item with the keyboard event', () => {
    const onClick = vi.fn();
    const menu = new Menu();
    menu.addItem((item) => item.setTitle('a'));
    menu.addItem((item) => item.setTitle('b').onClick(onClick));
    menu.showAtPosition({ x: 0, y: 0 });
    press('ArrowUp');
    press('Enter');
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0]?.[0]).toBeInstanceOf(KeyboardEvent);
    expect(menu.dom.isConnected).toBe(false);
  });

  it('swallows the keys it has no use for, except combinations with Ctrl or Cmd', () => {
    const menu = simple('a');
    menu.showAtPosition({ x: 0, y: 0 });
    expect(press('x').defaultPrevented).toBe(true);
    expect(press(' ').defaultPrevented).toBe(true);
    expect(press('Tab').defaultPrevented).toBe(true);
    expect(press('c', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(press('c', { metaKey: true }).defaultPrevented).toBe(false);
    expect(menu.dom.isConnected).toBe(true);
    menu.hide();
    expect(press('x').defaultPrevented).toBe(false);
  });

  it('hover highlights the row under the pointer', () => {
    const menu = simple('a', 'b');
    menu.showAtPosition({ x: 0, y: 0 });
    const rows = Array.from(menu.dom.querySelectorAll('.menu-item')) as HTMLElement[];
    rows[1]?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    expect(rows.map((row) => row.classList.contains('selected'))).toEqual([false, true]);
    menu.dom.dispatchEvent(new MouseEvent('mouseleave'));
    expect(menu.dom.querySelector('.selected')).toBeNull();
  });
});

describe('submenus', () => {
  function withSubmenu(onPick: () => void = () => {}): { menu: Menu; sub: Menu; opener: MenuItem } {
    const menu = new Menu();
    let opener!: MenuItem;
    let sub!: Menu;
    menu.addItem((item) => item.setTitle('first'));
    menu.addItem((item) => {
      opener = item as MenuItem;
      // The call form Kanban uses: chained, the result is the submenu.
      sub = (item.setTitle('Move to').setIcon('lucide-folder') as MenuItem).setSubmenu();
      sub.addItem((child) => child.setTitle('Inbox').onClick(onPick));
      sub.addItem((child) => child.setTitle('Archive'));
    });
    return { menu, sub, opener };
  }

  it('setSubmenu returns a Menu, keeps it on item.submenu and marks the row', () => {
    const { menu, sub, opener } = withSubmenu();
    expect(sub).toBeInstanceOf(Menu);
    // The Copilot form: call, then read the property.
    expect(opener.submenu).toBe(sub);
    expect(opener.setSubmenu()).toBe(sub);
    expect(new MenuItem(menu).submenu).toBeNull();
    menu.showAtPosition({ x: 0, y: 0 });
    expect(tree(opener.dom)).toBe(
      [
        'div.menu-item.tappable.has-submenu',
        '  div.menu-item-icon',
        '    svg.svg-icon.lucide-folder',
        '  div.menu-item-title',
        '  div.menu-item-icon.mod-submenu',
        '    svg.svg-icon.lucide-chevron-right',
      ].join('\n'),
    );
  });

  it('opens as a second .menu on body, by click and by ArrowRight; ArrowLeft and Escape close only the submenu', () => {
    const { menu, sub, opener } = withSubmenu();
    menu.showAtPosition({ x: 0, y: 0 });
    opener.dom.click();
    expect(Array.from(document.body.querySelectorAll(':scope > .menu'))).toEqual([menu.dom, sub.dom]);
    expect(fake.keymap.scope).toBe(sub.scope);
    press('ArrowLeft');
    expect(sub.dom.isConnected).toBe(false);
    expect(menu.dom.isConnected).toBe(true);
    expect(fake.keymap.scope).toBe(menu.scope);

    // Keyboard: the opener is still highlighted; ArrowRight opens and lands on the first child.
    press('ArrowRight');
    expect(sub.dom.isConnected).toBe(true);
    expect(sub.dom.querySelector('.selected .menu-item-title')?.textContent).toBe('Inbox');
    press('Escape');
    expect(sub.dom.isConnected).toBe(false);
    expect(menu.dom.isConnected).toBe(true);
    press('Escape');
    expect(menu.dom.isConnected).toBe(false);
  });

  it('choosing in the submenu closes the whole chain; a press in the submenu is not "outside"', () => {
    const onPick = vi.fn();
    const { menu, sub, opener } = withSubmenu(onPick);
    const hidden = vi.fn();
    menu.onHide(hidden);
    menu.showAtPosition({ x: 0, y: 0 });
    opener.dom.click();
    sub.dom.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(menu.dom.isConnected).toBe(true);
    (sub.dom.querySelector('.menu-item') as HTMLElement).click();
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(menu.dom.isConnected).toBe(false);
    expect(sub.dom.isConnected).toBe(false);
    expect(hidden).toHaveBeenCalledTimes(1);
    expect(fake.keymap.scope).toBe(fake.scope);
  });

  it('resting on the opener opens the submenu; resting on another row closes it', () => {
    vi.useFakeTimers();
    const { menu, sub, opener } = withSubmenu();
    menu.showAtPosition({ x: 0, y: 0 });
    opener.dom.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    expect(sub.dom.isConnected).toBe(false);
    vi.advanceTimersByTime(250);
    expect(sub.dom.isConnected).toBe(true);
    // Crossing another row on the way into the submenu must not close it.
    const first = menu.dom.querySelector('.menu-item') as HTMLElement;
    first.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    menu.dom.dispatchEvent(new MouseEvent('mouseleave'));
    vi.advanceTimersByTime(250);
    expect(sub.dom.isConnected).toBe(true);
    expect(opener.dom.classList.contains('selected')).toBe(true);
    // Staying on the other row does.
    first.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    vi.advanceTimersByTime(250);
    expect(sub.dom.isConnected).toBe(false);
  });
});

describe('phone profile', () => {
  beforeEach(() => {
    Platform.isPhone = true;
  });

  it('is a bottom sheet over a backdrop, without coordinates', () => {
    const menu = simple('a', 'b');
    menu.showAtPosition({ x: 100, y: 100 });
    const layers = Array.from(document.body.children).filter((el) => el.matches('.suggestion-bg, .menu'));
    expect(layers.map((el) => el.className)).toEqual(['suggestion-bg', 'menu mod-sheet']);
    expect(menu.dom.style.left).toBe('');
    expect(menu.dom.style.top).toBe('');
    expect(menu.dom.firstElementChild?.className).toBe('menu-grabber');
    // The backdrop closes on click, not on the press, so the tap cannot fall through.
    const bg = layers[0] as HTMLElement;
    bg.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(menu.dom.isConnected).toBe(true);
    bg.click();
    expect(menu.dom.isConnected).toBe(false);
    expect(document.body.querySelector('.suggestion-bg')).toBeNull();
  });

  it('dragging the grabber down far enough dismisses; a short drag snaps back', () => {
    const menu = simple('a');
    menu.showAtPosition({ x: 0, y: 0 });
    const drag = (to: number): void => {
      const grabber = menu.grabberEl;
      const pointer = (type: string, y: number, time: number): void => {
        const evt = new MouseEvent(type, { bubbles: true, clientY: y });
        Object.defineProperty(evt, 'pointerId', { value: 1 });
        Object.defineProperty(evt, 'pointerType', { value: 'touch' });
        Object.defineProperty(evt, 'timeStamp', { value: time });
        grabber.dispatchEvent(evt);
      };
      pointer('pointerdown', 0, 0);
      pointer('pointermove', to / 2, 500);
      pointer('pointermove', to, 1000);
      pointer('pointerup', to, 1500);
    };
    drag(20);
    expect(menu.dom.isConnected).toBe(true);
    expect(menu.dom.style.transform).toBe('');
    drag(400);
    expect(menu.dom.isConnected).toBe(false);
  });

  it('a submenu replaces its parent sheet and gives it back when dismissed', () => {
    const menu = new Menu();
    let opener!: MenuItem;
    menu.addItem((item) => {
      opener = item as MenuItem;
      item.setTitle('More');
      opener.setSubmenu().addItem((child) => child.setTitle('child'));
    });
    menu.showAtPosition({ x: 0, y: 0 });
    opener.dom.click();
    const sub = opener.submenu as Menu;
    expect(sub.dom.className).toBe('menu mod-sheet');
    expect(menu.dom.style.display).toBe('none');
    expect(document.body.querySelectorAll('.suggestion-bg').length).toBe(1);
    sub.hide();
    expect(menu.dom.style.display).toBe('');
    expect(menu.dom.isConnected).toBe(true);
  });
});
