import type * as O from 'obsidian';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Menu } from './menu';
import { Modal } from './modal';
import { overlayCount, topOverlay } from './overlay-stack';
import { PopoverSuggest } from './suggest';
import { fakeApp, type FakeApp } from './testing';

class Popup extends PopoverSuggest<string> {
  renderSuggestion(value: string, el: HTMLElement): void {
    el.setText(value);
  }
  selectSuggestion(): void {}
}

let fake: FakeApp;
beforeEach(() => {
  fake = fakeApp();
  (globalThis as { app?: O.App }).app = fake.app;
});
afterEach(() => {
  while (topOverlay()) topOverlay()?.onHistoryBack();
  fake.stop();
  delete (globalThis as { app?: O.App }).app;
  document.body.empty();
});

describe('the stack of open overlays', () => {
  it('is empty until something opens, and again after everything closed', () => {
    expect(topOverlay()).toBeNull();
    const modal = new Modal(fake.app);
    expect(overlayCount()).toBe(0);
    modal.open();
    expect(topOverlay()).toBe(modal);
    modal.close();
    expect(topOverlay()).toBeNull();
    expect(overlayCount()).toBe(0);
  });

  it('going back closes the topmost overlay first: suggestion, then menu, then the modals in reverse order', () => {
    const first = new Modal(fake.app);
    const second = new Modal(fake.app);
    first.open();
    second.open();
    const menu = new Menu();
    menu.addItem((item) => item.setTitle('One'));
    menu.showAtPosition({ x: 10, y: 10 });
    const popup = new Popup(fake.app);
    popup.open();
    expect(overlayCount()).toBe(4);

    expect(topOverlay()).toBe(popup);
    topOverlay()?.onHistoryBack();
    expect(popup.isOpen).toBe(false);

    expect(topOverlay()).toBe(menu);
    topOverlay()?.onHistoryBack();
    expect(menu.dom.isConnected).toBe(false);

    expect(topOverlay()).toBe(second);
    topOverlay()?.onHistoryBack();
    expect(second.containerEl.isConnected).toBe(false);
    expect(first.containerEl.isConnected).toBe(true);

    topOverlay()?.onHistoryBack();
    expect(first.containerEl.isConnected).toBe(false);
    expect(topOverlay()).toBeNull();
  });

  it('forgets an overlay that was closed out of order', () => {
    const below = new Modal(fake.app);
    const above = new Modal(fake.app);
    below.open();
    above.open();
    below.close();
    expect(overlayCount()).toBe(1);
    expect(topOverlay()).toBe(above);
  });

  it('a submenu is above its parent, and a menu without items never registers', () => {
    const empty = new Menu();
    empty.showAtPosition({ x: 0, y: 0 });
    expect(overlayCount()).toBe(0);

    const menu = new Menu();
    let submenu: O.Menu | null = null;
    menu.addItem((item) => {
      item.setTitle('More');
      submenu = (item as unknown as { setSubmenu(): O.Menu }).setSubmenu();
      submenu.addItem((child) => child.setTitle('Inner'));
    });
    menu.showAtPosition({ x: 10, y: 10 });
    expect(topOverlay()).toBe(menu);
    menu.dom.querySelector<HTMLElement>('.menu-item')?.click();
    expect(topOverlay()).toBe(submenu);
    topOverlay()?.onHistoryBack();
    expect(topOverlay()).toBe(menu);
  });

  it('uses the override of a subclass', () => {
    const calls: string[] = [];
    class Stepped extends Modal {
      onHistoryBack(): void {
        calls.push('back');
      }
    }
    const modal = new Stepped(fake.app);
    modal.open();
    topOverlay()?.onHistoryBack();
    expect(calls).toEqual(['back']);
    expect(modal.containerEl.isConnected).toBe(true);
    modal.close();
  });
});
