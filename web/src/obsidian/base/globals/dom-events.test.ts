// Vectors from design/compat/globals-and-dom.md §15 ("Events") and the rules of §7-8.
//
// `onNodeInserted` depends on a CSS animation starting, which needs a rendering engine. Here its
// bookkeeping and its event filter are driven with hand-made `animationstart` events; that the
// browser really fires them on insertion can only be checked in a real browser.
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  document.body.innerHTML = '';
});

function click(el: Element, type = 'click'): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  return event;
}

describe('on / off delegation', () => {
  it('calls the listener once with this === host and the matched element', () => {
    const p = document.body.createEl('div');
    const item = p.createDiv('item');
    const inner = item.createSpan();
    const calls: unknown[][] = [];
    p.on('click', '.item', function (this: HTMLElement, ...args: unknown[]) {
      calls.push([this, ...args]);
    });
    const event = click(inner);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(3);
    expect(calls[0]![0]).toBe(p);
    expect(calls[0]![1]).toBe(event);
    expect(calls[0]![2]).toBe(item);
  });

  it('returns undefined and ignores the listener\'s return value', () => {
    const p = document.body.createEl('div');
    const item = p.createDiv('item');
    expect(p.on('click', '.item', () => false)).toBeUndefined();
    expect(click(item).defaultPrevented).toBe(false);
  });

  it('picks the innermost match for nested matches, one call per event', () => {
    const p = document.body.createEl('div');
    const outer = p.createDiv('m');
    const inner = outer.createDiv('m');
    const listener = vi.fn();
    p.on('click', '.m', listener);
    click(inner);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0]![1]).toBe(inner);
  });

  it('the host itself can be the match; ancestors of the host never are', () => {
    const ancestor = document.body.createDiv('zone');
    const host = ancestor.createDiv('zone host');
    const child = host.createSpan();
    const onHost = vi.fn();
    host.on('click', '.host', onHost);
    click(child);
    expect(onHost).toHaveBeenCalledTimes(1);
    expect(onHost.mock.calls[0]![1]).toBe(host);

    const plainHost = ancestor.createDiv();
    const plainChild = plainHost.createSpan();
    const onAncestor = vi.fn();
    plainHost.on('click', '.zone', onAncestor);
    click(plainChild);
    expect(onAncestor).not.toHaveBeenCalled();
  });

  it('does not call the listener when nothing between target and host matches', () => {
    const p = document.body.createEl('div');
    const other = p.createSpan();
    const listener = vi.fn();
    p.on('click', '.item', listener);
    click(other);
    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps its bookkeeping in an own, enumerable _EVENTS property', () => {
    const p = createEl('div');
    expect(p._EVENTS).toBeUndefined();
    const listener = (): void => {};
    const options = { capture: true };
    p.on('click', '.item', listener, options);
    expect(Object.keys(p)).toContain('_EVENTS');
    const entry = p._EVENTS!.click![0]!;
    expect(entry.selector).toBe('.item');
    expect(entry.listener).toBe(listener);
    expect(entry.options).toBe(options);
    expect(typeof entry.callback).toBe('function');
    expect(entry.callback).not.toBe(listener);
  });

  it('does not de-duplicate: registering twice calls twice, and one off removes both', () => {
    const p = document.body.createEl('div');
    const item = p.createDiv('item');
    const listener = vi.fn();
    p.on('click', '.item', listener);
    p.on('click', '.item', listener);
    click(item);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(p.off('click', '.item', listener)).toBeUndefined();
    click(item);
    expect(listener).toHaveBeenCalledTimes(2);
    // The emptied array stays behind.
    expect(p._EVENTS!.click).toEqual([]);
  });

  it('off only removes the exact selector/listener/options triple', () => {
    const p = document.body.createEl('div');
    const item = p.createDiv('item');
    const listener = vi.fn();
    const options = { capture: true };
    p.on('click', '.item', listener, options);
    p.off('click', '.item', listener, { capture: true }); // equal but not identical
    p.off('click', '.other', listener, options);
    p.off('click', '.item', () => {}, options);
    click(item);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(p._EVENTS!.click).toHaveLength(1);
    p.off('click', '.item', listener, options);
    click(item);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('off is a no-op when nothing was registered for the type', () => {
    const p = createEl('div');
    expect(() => p.off('click', '.x', () => {})).not.toThrow();
    expect(p._EVENTS).toBeUndefined();
  });

  it('{once: true} is spent by the first event even when the selector did not match', () => {
    const p = document.body.createEl('div');
    const item = p.createDiv('item');
    const other = p.createSpan();
    const listener = vi.fn();
    p.on('click', '.item', listener, { once: true });
    click(other);
    click(item);
    expect(listener).not.toHaveBeenCalled();
    // The bookkeeping entry is left behind.
    expect(p._EVENTS!.click).toHaveLength(1);
  });

  it('ignores targets that are not elements', () => {
    const p = document.body.createEl('div', 'item');
    const text = p.appendChild(document.createTextNode('t'));
    const listener = vi.fn();
    p.on('click', '.item', listener);
    text.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(listener).not.toHaveBeenCalled();
  });

  it('works on documents', () => {
    const item = document.body.createDiv('doc-item');
    const calls: unknown[][] = [];
    const listener = function (this: Document, ...args: unknown[]): void {
      calls.push([this, ...args]);
    };
    document.on('click', '.doc-item', listener);
    click(item.createSpan());
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toBe(document);
    expect(calls[0]![2]).toBe(item);
    document.off('click', '.doc-item', listener);
    click(item);
    expect(calls).toHaveLength(1);
  });
});

describe('onClickEvent and trigger', () => {
  it('onClickEvent listens for click and auxclick only', () => {
    const el = document.body.createEl('button');
    const listener = vi.fn();
    expect(el.onClickEvent(listener)).toBeUndefined();
    click(el, 'click');
    click(el, 'auxclick');
    click(el, 'contextmenu');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('trigger dispatches a plain, bubbling, non-cancelable Event', () => {
    const parent = document.body.createEl('div');
    const el = parent.createEl('button');
    let seen: Event | undefined;
    parent.addEventListener('click', (event) => (seen = event));
    expect(el.trigger('click')).toBeUndefined();
    expect(seen).toBeDefined();
    expect(seen!.target).toBe(el);
    expect(seen!.bubbles).toBe(true);
    expect(seen!.cancelable).toBe(false);
    expect(seen!.isTrusted).not.toBe(true); // happy-dom leaves isTrusted undefined; browsers say false
    expect(seen instanceof MouseEvent).toBe(false);
    expect(seen!.constructor).toBe(Event);
  });
});

describe('onNodeInserted / onWindowMigrated', () => {
  function animationStart(el: Element, animationName: string, bubbles = true): void {
    el.dispatchEvent(new AnimationEvent('animationstart', { animationName, bubbles }));
  }
  function shown(el: HTMLElement, value = true): void {
    Object.defineProperty(el, 'isShown', { value: () => value, configurable: true });
  }

  it('marks the element and fires for its own node-inserted animation while shown', () => {
    const el = document.body.createEl('div');
    shown(el);
    const listener = vi.fn();
    const unregister = el.onNodeInserted(listener);
    expect(typeof unregister).toBe('function');
    expect(el.hasClass('node-insert-event')).toBe(true);
    animationStart(el, 'node-inserted');
    animationStart(el, 'node-inserted');
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledWith();
  });

  it('ignores other animations, bubbled events from descendants and hidden elements', () => {
    const el = document.body.createEl('div');
    const child = el.createEl('span');
    const listener = vi.fn();
    el.onNodeInserted(listener);
    shown(el);
    animationStart(el, 'fade-in');
    animationStart(child, 'node-inserted');
    shown(el, false);
    animationStart(el, 'node-inserted');
    expect(listener).not.toHaveBeenCalled();
  });

  it('once: the registration is gone before the listener runs', () => {
    const el = document.body.createEl('div');
    shown(el);
    const seenClass: boolean[] = [];
    el.onNodeInserted(() => seenClass.push(el.hasClass('node-insert-event')), true);
    animationStart(el, 'node-inserted');
    animationStart(el, 'node-inserted');
    expect(seenClass).toEqual([false]);
  });

  it('keeps the marker class until the last registration is removed', () => {
    const el = document.body.createEl('div');
    shown(el);
    const a = vi.fn();
    const b = vi.fn();
    const offA = el.onNodeInserted(a);
    const offB = el.onNodeInserted(b);
    offA();
    expect(el.hasClass('node-insert-event')).toBe(true);
    animationStart(el, 'node-inserted');
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
    offB();
    expect(el.hasClass('node-insert-event')).toBe(false);
    animationStart(el, 'node-inserted');
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('onWindowMigrated returns a callable and never fires in a single window', () => {
    const el = document.body.createEl('div');
    shown(el);
    const listener = vi.fn();
    const unregister = el.onWindowMigrated(listener);
    expect(el.hasClass('node-insert-event')).toBe(true);
    animationStart(el, 'node-inserted');
    expect(listener).not.toHaveBeenCalled();
    expect(() => unregister()).not.toThrow();
    expect(el.hasClass('node-insert-event')).toBe(false);
  });

  it('onWindowMigrated reports a window change after an insertion', () => {
    const el = document.body.createEl('div');
    shown(el);
    const listener = vi.fn();
    el.onWindowMigrated(listener);
    const otherWindow = { name: 'other' } as unknown as Window;
    Object.defineProperty(el, 'win', { value: otherWindow, configurable: true });
    animationStart(el, 'node-inserted');
    animationStart(el, 'node-inserted');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(otherWindow);
  });
});

describe('event object extensions', () => {
  it('a real click has targetNode, win, doc and instanceOf', () => {
    const el = document.body.createEl('button');
    let event: MouseEvent | undefined;
    el.addEventListener('click', (e) => (event = e));
    el.click();
    expect(event).toBeDefined();
    expect(event!.targetNode).toBe(event!.target);
    expect(event!.targetNode).toBe(el);
    expect(event!.win).toBe(window);
    expect(event!.doc).toBe(document);
    expect(event!.instanceOf(MouseEvent)).toBe(true);
    expect(event!.instanceOf(KeyboardEvent)).toBe(false);
  });

  it('synthetic UI events fall back to the realm window', () => {
    expect(new MouseEvent('click').win).toBe(window);
    expect(new KeyboardEvent('keydown').doc).toBe(document);
    expect(new MouseEvent('click').targetNode).toBeNull();
  });

  it('plain Event and CustomEvent do not get the UIEvent members', () => {
    expect((new Event('x') as unknown as Record<string, unknown>).win).toBeUndefined();
    expect((new Event('x') as unknown as Record<string, unknown>).doc).toBeUndefined();
    expect((new CustomEvent('x') as unknown as Record<string, unknown>).targetNode).toBeUndefined();
    expect((new CustomEvent('x') as unknown as Record<string, unknown>).instanceOf).toBeUndefined();
  });

  it('the getters are getter-only and non-enumerable', () => {
    for (const name of ['targetNode', 'win', 'doc']) {
      const d = Object.getOwnPropertyDescriptor(UIEvent.prototype, name);
      expect(typeof d?.get, name).toBe('function');
      expect(d?.set, name).toBeUndefined();
      expect(d?.enumerable, name).toBe(false);
    }
  });

  it('every event carries constructorWin', () => {
    expect(new Event('x').constructorWin).toBe(window);
    expect(new MouseEvent('click').constructorWin).toBe(window);
  });

  it('Touch.touchType is not polyfilled', () => {
    expect(Object.prototype.hasOwnProperty.call(Touch.prototype, 'touchType')).toBe(false);
  });
});
