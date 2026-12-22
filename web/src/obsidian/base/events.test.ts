import { afterEach, describe, expect, it, vi } from 'vitest';
import { Events, type EventRefInternal } from './events';

afterEach(() => {
  vi.useRealTimers();
});

describe('Events', () => {
  it('keeps listeners in the own property `_`, keyed by name', () => {
    const events = new Events();
    expect(Object.prototype.hasOwnProperty.call(events, '_')).toBe(true);
    const fn = (): void => {};
    const ctx = {};
    const ref = events.on('change', fn, ctx) as EventRefInternal;
    expect(ref).toEqual({ e: events, name: 'change', fn, ctx });
    expect(ref.e).toBe(events);
    expect(events._.change).toEqual([ref]);
  });

  it('calls listeners in registration order with the given context and arguments', () => {
    const events = new Events();
    const calls: unknown[] = [];
    const ctx = { id: 1 };
    events.on('x', function (this: unknown, ...args: unknown[]) {
      calls.push(['a', this, args]);
    }, ctx);
    events.on('x', function (this: unknown, ...args: unknown[]) {
      calls.push(['b', this, args]);
    });
    events.trigger('x', 1, 'two');
    expect(calls).toEqual([
      ['a', ctx, [1, 'two']],
      ['b', undefined, [1, 'two']],
    ]);
  });

  it('does nothing for an event without listeners', () => {
    expect(() => new Events().trigger('nope', 1)).not.toThrow();
  });

  it('off removes every registration of that function and deletes the emptied list', () => {
    const events = new Events();
    const a = vi.fn();
    const b = vi.fn();
    events.on('x', a);
    events.on('x', b);
    events.on('x', a);
    events.off('x', a);
    events.trigger('x');
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
    events.off('x', b);
    expect('x' in events._).toBe(false);
  });

  it('off without a function removes all listeners of the name', () => {
    const events = new Events();
    const a = vi.fn();
    events.on('x', a);
    events.on('x', vi.fn());
    (events.off as (name: string) => void)('x');
    expect('x' in events._).toBe(false);
  });

  it('offref removes exactly that registration and ignores a falsy ref', () => {
    const events = new Events();
    const fn = vi.fn();
    const first = events.on('x', fn);
    events.on('x', fn);
    events.offref(first);
    events.trigger('x');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(() => events.offref(null as never)).not.toThrow();
    expect(() => events.offref(undefined as never)).not.toThrow();
    // Removing a ref twice is harmless.
    expect(() => events.offref(first)).not.toThrow();
  });

  it('triggers a snapshot: listeners added during a trigger wait, removed ones still run', () => {
    const events = new Events();
    const late = vi.fn();
    const second = vi.fn();
    let secondRef: ReturnType<Events['on']>;
    events.on('x', () => {
      events.on('x', late);
      events.offref(secondRef);
    });
    secondRef = events.on('x', second);
    events.trigger('x');
    expect(late).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    events.trigger('x');
    expect(late).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('keeps going after a throwing listener and rethrows asynchronously', () => {
    vi.useFakeTimers();
    const events = new Events();
    const after = vi.fn();
    const boom = new Error('boom');
    events.on('x', () => {
      throw boom;
    });
    events.on('x', after);
    expect(() => events.trigger('x')).not.toThrow();
    expect(after).toHaveBeenCalledTimes(1);
    expect(() => vi.runAllTimers()).toThrow(boom);
  });

  it('treats event names that Object.prototype also has like any other name', () => {
    // The store is a plain object, so `_['toString']` is inherited. That must not be taken for a
    // listener list: triggering an event nobody listens to is a no-op, whatever its name.
    const events = new Events();
    expect(() => events.trigger('toString')).not.toThrow();
    expect(() => events.trigger('constructor', 1)).not.toThrow();
    expect(() => (events.off as (name: string) => void)('hasOwnProperty')).not.toThrow();
    expect(() => events.offref({ e: events, name: 'valueOf', fn: () => {}, ctx: undefined } as EventRefInternal)).not.toThrow();

    const calls: unknown[] = [];
    const ref = events.on('constructor', (value) => calls.push(value));
    events.on('__proto__', () => calls.push('proto'));
    events.trigger('constructor', 5);
    events.trigger('__proto__');
    expect(calls).toEqual([5, 'proto']);
    // Still a plain object with the lists as own properties.
    expect(Object.getPrototypeOf(events._)).toBe(Object.prototype);
    expect(Object.keys(events._).sort()).toEqual(['__proto__', 'constructor']);

    events.offref(ref);
    events.off('__proto__', undefined as never);
    expect(Object.keys(events._)).toEqual([]);
    events.trigger('constructor', 6);
    expect(calls).toEqual([5, 'proto']);
  });

  it('works for objects that borrow the prototype without running the constructor', () => {
    const borrowed = Object.create(Events.prototype) as Events;
    const fn = vi.fn();
    borrowed.on('x', fn);
    borrowed.trigger('x', 7);
    expect(fn).toHaveBeenCalledWith(7);
  });
});
