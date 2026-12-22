import { afterEach, describe, expect, it, vi } from 'vitest';
import { Component } from './component';
import { Events } from './events';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

class Probe extends Component {
  constructor(private readonly log: string[], private readonly id: string, private readonly loadResult?: unknown) {
    super();
  }
  override onload(): void {
    this.log.push(`load ${this.id}`);
    return this.loadResult as void;
  }
  override onunload(): void {
    this.log.push(`unload ${this.id}`);
  }
}

describe('Component', () => {
  it('starts with the own state plugins read', () => {
    const c = new Component();
    expect(Object.keys(c).sort()).toEqual(['_children', '_events', '_loaded']);
    expect(c._loaded).toBe(false);
    expect(c._events).toEqual([]);
    expect(c._children).toEqual([]);
  });

  it('has no-op lifecycle hooks that subclasses can call through super', () => {
    const c = new Component();
    expect(c.onload()).toBeUndefined();
    expect(c.onunload()).toBeUndefined();
  });

  it('load sets _loaded before onload, loads children in order and is a no-op when repeated', () => {
    const log: string[] = [];
    const parent = new (class extends Probe {
      override onload(): void {
        log.push(`loaded flag ${this._loaded}`);
        super.onload();
      }
    })(log, 'parent');
    parent.addChild(new Probe(log, 'a'));
    parent.addChild(new Probe(log, 'b'));
    expect(log).toEqual([]);
    expect(parent.load()).toBeUndefined();
    parent.load();
    expect(log).toEqual(['loaded flag true', 'load parent', 'load a', 'load b']);
  });

  it('load returns a promise when onload or a child returns something truthy', async () => {
    const log: string[] = [];
    let resolveChild!: (value: string) => void;
    const childPromise = new Promise<string>((resolve) => (resolveChild = resolve));
    const parent = new Probe(log, 'parent', Promise.resolve('own'));
    parent.addChild(new Probe(log, 'child', childPromise));
    const result = parent.load();
    expect(result).toBeInstanceOf(Promise);
    let settled = false;
    void (result as Promise<unknown>).then(() => (settled = true));
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false); // still waiting for the child's onload
    resolveChild('kid');
    await result;
    expect(settled).toBe(true);
  });

  it('addChild loads immediately when the parent is loaded and returns the child', () => {
    const log: string[] = [];
    const parent = new Probe(log, 'parent');
    parent.load();
    const child = new Probe(log, 'child');
    expect(parent.addChild(child)).toBe(child);
    expect(child._loaded).toBe(true);
    expect(log).toEqual(['load parent', 'load child']);
  });

  it('unloads children LIFO, then cleanup callbacks LIFO, then onunload; _loaded is cleared first', () => {
    const log: string[] = [];
    const parent = new Probe(log, 'parent');
    parent.load();
    parent.addChild(new Probe(log, 'a'));
    parent.addChild(new Probe(log, 'b'));
    parent.register(() => log.push(`cb 1 loaded=${parent._loaded}`));
    parent.register(() => {
      log.push('cb 2');
      parent.unload(); // re-entrant unload is a no-op
    });
    log.length = 0;
    parent.unload();
    expect(log).toEqual(['unload b', 'unload a', 'cb 2', 'cb 1 loaded=false', 'unload parent']);
    expect(parent._children).toEqual([]);
    expect(parent._events).toEqual([]);
    log.length = 0;
    parent.unload();
    expect(log).toEqual([]);
  });

  it('unload does nothing on a component that was never loaded', () => {
    const cb = vi.fn();
    const c = new Component();
    c.register(cb);
    c.unload();
    expect(cb).not.toHaveBeenCalled();
  });

  it('keeps unloading after a throwing cleanup callback and logs the error', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log: string[] = [];
    const c = new Probe(log, 'c');
    c.load();
    c.register(() => log.push('first'));
    c.register(() => {
      throw new Error('bad cleanup');
    });
    c.unload();
    expect(log).toEqual(['load c', 'first', 'unload c']);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('removeChild unloads a present child and ignores a stranger', () => {
    const log: string[] = [];
    const parent = new Probe(log, 'parent');
    const child = new Probe(log, 'child');
    const stranger = new Probe(log, 'stranger');
    stranger.load();
    parent.load();
    parent.addChild(child);
    log.length = 0;
    expect(parent.removeChild(child)).toBe(child);
    expect(parent.removeChild(stranger)).toBe(stranger);
    expect(log).toEqual(['unload child']);
    expect(parent._children).toEqual([]);
    expect(stranger._loaded).toBe(true);
  });

  it('registerEvent detaches the listener on unload', () => {
    const events = new Events();
    const fn = vi.fn();
    const c = new Component();
    c.load();
    c.registerEvent(events.on('x', fn));
    events.trigger('x');
    c.unload();
    events.trigger('x');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('registerDomEvent listens now and stops on unload, honouring options', () => {
    const el = document.createElement('div');
    const child = el.appendChild(document.createElement('span'));
    const order: string[] = [];
    const c = new Component();
    c.load();
    child.addEventListener('click', () => order.push('target'));
    c.registerDomEvent(el, 'click', () => order.push('capture'), true);
    child.click();
    expect(order).toEqual(['capture', 'target']);
    c.unload();
    child.click();
    expect(order).toEqual(['capture', 'target', 'target']);
  });

  it('registerInterval returns the id and clears it on unload', () => {
    vi.useFakeTimers();
    const tick = vi.fn();
    const c = new Component();
    c.load();
    const id = window.setInterval(tick, 10);
    expect(c.registerInterval(id)).toBe(id);
    vi.advanceTimersByTime(25);
    expect(tick).toHaveBeenCalledTimes(2);
    c.unload();
    vi.advanceTimersByTime(50);
    expect(tick).toHaveBeenCalledTimes(2);
  });

  it('registerScopeEvent unregisters the handler from its scope on unload', () => {
    const unregister = vi.fn();
    const handler = { scope: { unregister }, modifiers: null, key: null } as never;
    const c = new Component();
    c.load();
    c.registerScopeEvent(handler);
    c.unload();
    expect(unregister).toHaveBeenCalledWith(handler);
  });

  it('a child added during onload is loaded right there, once (plugin-loader §5.2)', () => {
    const log: string[] = [];
    class Parent extends Component {
      override onload(): void {
        log.push('parent start');
        this.addChild(new Probe(log, 'child'));
        log.push('parent end');
      }
    }
    new Parent().load();
    // Loaded at addChild because _loaded is already set; the pass over the children afterwards is a no-op.
    expect(log).toEqual(['parent start', 'load child', 'parent end']);
  });

  it('a throwing child does not disturb the order: remaining children LIFO, then the callbacks, then onunload', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log: string[] = [];
    class Bad extends Component {
      override onunload(): void {
        log.push('unload bad');
        throw new Error('bad child');
      }
    }
    const parent = new Probe(log, 'parent');
    parent.load();
    parent.addChild(new Probe(log, 'a'));
    parent.addChild(new Bad());
    parent.addChild(new Probe(log, 'c'));
    parent.register(() => log.push('cb'));
    log.length = 0;
    parent.unload();
    expect(log).toEqual(['unload c', 'unload bad', 'unload a', 'cb', 'unload parent']);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('runs a cleanup that was registered while unloading, and can be loaded again afterwards', () => {
    const log: string[] = [];
    const c = new Probe(log, 'c');
    c.load();
    c.register(() => {
      log.push('first');
      c.register(() => log.push('late'));
    });
    c.unload();
    expect(log).toEqual(['load c', 'first', 'late', 'unload c']);
    expect(c._events).toEqual([]);
    c.load();
    expect(c._loaded).toBe(true);
    expect(log.slice(-1)).toEqual(['load c']);
  });
});
