// Vectors from design/compat/globals-and-dom.md §15 ("Language level") plus the edge cases of §3.
import { describe, expect, it, vi } from 'vitest';

const descriptor = (target: object, name: string): PropertyDescriptor | undefined => Object.getOwnPropertyDescriptor(target, name);

describe('Object helpers', () => {
  it('Object.isEmpty', () => {
    expect(Object.isEmpty(null as never)).toBe(true);
    expect(Object.isEmpty(undefined as never)).toBe(true);
    expect(Object.isEmpty({})).toBe(true);
    expect(Object.isEmpty({ a: 1 })).toBe(false);
    expect(Object.isEmpty([] as never)).toBe(true);
    expect(Object.isEmpty([1] as never)).toBe(false);
    expect(Object.isEmpty('' as never)).toBe(true);
    expect(Object.isEmpty('a' as never)).toBe(false);
    expect(Object.isEmpty(Object.create({ a: 1 }))).toBe(true);
  });

  it('Object.each stops only on a strict false', () => {
    const visited: string[] = [];
    const result = Object.each({ a: 1, b: 2, c: 3 }, (_value, key) => {
      visited.push(key as string);
      return key === 'b' ? false : undefined;
    });
    expect(result).toBe(false);
    expect(visited).toEqual(['a', 'b']);
    expect(Object.each({ a: 1 }, () => 0 as never)).toBe(true);
    expect(Object.each(null as never, () => false)).toBe(true);
  });

  it('Object.each passes (value, key) and the context, and skips inherited keys', () => {
    const seen: unknown[] = [];
    const context = { tag: 'ctx' };
    const object = Object.create({ inherited: 0 }) as Record<string, number>;
    object.own = 1;
    Object.each(object, function (this: unknown, value, key) {
      seen.push([this, value, key]);
    }, context);
    expect(seen).toEqual([[context, 1, 'own']]);
  });

  it('the typings example for Object.each', () => {
    const check = function (this: { min: number }, value: number): boolean {
      return value > this.min;
    };
    expect(Object.each({ a: 1, b: 2 }, check, { min: 0 })).toBe(true);
    expect(Object.each({ a: 1, b: 2 }, check, { min: 1 })).toBe(false);
  });
});

describe('Array helpers', () => {
  it('Array.combine', () => {
    expect(Array.combine([[1, 2], [], [3]])).toEqual([1, 2, 3]);
    expect(Array.combine([])).toEqual([]);
  });

  it('first / last', () => {
    expect([].first()).toBeUndefined();
    expect([1, 2, 3].first()).toBe(1);
    expect([].last()).toBeUndefined();
    expect([1, 2, 3].last()).toBe(3);
  });

  it('contains is the very same function as includes', () => {
    expect(Array.prototype.contains).toBe(Array.prototype.includes);
    expect([NaN].contains(NaN)).toBe(true);
  });

  it('remove deletes every strictly equal element in place and returns undefined', () => {
    const a = [1, 2, 1, 3];
    expect(a.remove(1)).toBeUndefined();
    expect(a).toEqual([2, 3]);
    const b = [NaN, 1];
    b.remove(NaN);
    expect(b.length).toBe(2);
    const c = [1, 2, 3];
    c.remove(4);
    expect(c).toEqual([1, 2, 3]);
  });

  it('shuffle permutes in place and returns the same array', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    const a = [1, 2, 3, 4];
    expect(a.shuffle()).toBe(a);
    // Fisher-Yates with random() === 0 swaps each position with index 0.
    expect(a).toEqual([2, 3, 4, 1]);
    random.mockRestore();
    const b = Array.from({ length: 50 }, (_, i) => i);
    b.shuffle();
    expect([...b].sort((x, y) => x - y)).toEqual(Array.from({ length: 50 }, (_, i) => i));
  });

  it('unique returns a new array in first-occurrence order', () => {
    const a = [3, 1, 3, 2, 1];
    const unique = a.unique();
    expect(unique).toEqual([3, 1, 2]);
    expect(unique).not.toBe(a);
    expect(a).toEqual([3, 1, 3, 2, 1]);
    expect([NaN, NaN, 0, -0].unique().length).toBe(2);
  });

  it('findLastIndex', () => {
    expect([1, 2, 3, 2, 1].findLastIndex((x) => x === 2)).toBe(3);
    expect([1, 2, 3, 2, 1].findLastIndex((x) => x === 4)).toBe(-1);
  });

  it('adds nothing enumerable: for...in over an array yields only indices', () => {
    const keys: string[] = [];
    for (const key in [1]) keys.push(key);
    expect(keys).toEqual(['0']);
    const stringKeys: string[] = [];
    for (const key in Object('a')) stringKeys.push(key);
    expect(stringKeys).toEqual(['0']);
  });

  it('defines the prototype additions non-enumerable, writable and configurable', () => {
    for (const name of ['first', 'last', 'remove', 'shuffle', 'unique']) {
      expect(descriptor(Array.prototype, name), name).toMatchObject({ enumerable: false, writable: true, configurable: true });
    }
    expect(descriptor(String.prototype, 'format')).toMatchObject({ enumerable: false, writable: true, configurable: true });
    for (const [target, name] of [[Object, 'isEmpty'], [Math, 'clamp'], [Math, 'square'], [String, 'isString'], [Number, 'isNumber'], [window, 'isBoolean']] as const) {
      expect(descriptor(target, name)?.enumerable, name).toBe(false);
    }
  });
});

describe('Math helpers', () => {
  it('clamp', () => {
    expect(Math.clamp(5, 0, 3)).toBe(3);
    expect(Math.clamp(5, 3, 0)).toBe(0);
    expect(Math.clamp(-5, 3, 0)).toBe(0);
    expect(Math.clamp(10, 0, 5)).toBe(5);
    expect(Math.clamp(-10, 0, 5)).toBe(0);
    expect(Math.clamp(3, 0, 5)).toBe(3);
    expect(Math.clamp(NaN, 0, 5)).toBeNaN();
  });

  it('square', () => {
    expect(Math.square(2)).toBe(4);
    expect(Math.square(-2)).toBe(4);
  });
});

describe('String helpers', () => {
  it('String.isString', () => {
    expect(String.isString('foo')).toBe(true);
    expect(String.isString(new String('a'))).toBe(true);
    expect(String.isString(123)).toBe(false);
  });

  it('contains is the very same function as includes', () => {
    expect(String.prototype.contains).toBe(String.prototype.includes);
  });

  it('format replaces {n} placeholders and leaves the unfilled ones verbatim', () => {
    expect('{0} {2} {0}'.format('a')).toBe('a {2} a');
    expect('{0}'.format(null as never)).toBe('null');
    expect('{0}'.format()).toBe('{0}');
    expect('{0}'.format(0 as never)).toBe('0');
    expect('foo {0} bar {1} baz {0}'.format('qux', 'quux')).toBe('foo qux bar quux baz qux');
    expect('{00} {x} {-1}'.format('a', 'b')).toBe('{00} {x} {-1}');
    expect('{0}'.format([1, 2] as never)).toBe('1,2');
    expect('{0}'.format(undefined as never)).toBe('{0}');
  });
});

describe('type guards', () => {
  it('Number.isNumber', () => {
    expect(Number.isNumber(NaN)).toBe(true);
    expect(Number.isNumber(Infinity)).toBe(true);
    expect(Number.isNumber('1')).toBe(false);
    expect(Number.isNumber(new Number(1))).toBe(false);
  });

  it('isBoolean is a real global', () => {
    expect(isBoolean(false)).toBe(true);
    expect(isBoolean('not a boolean')).toBe(false);
    expect(isBoolean(new Boolean(true))).toBe(false);
    expect(window.isBoolean).toBe(isBoolean);
  });
});

describe('shims', () => {
  it('URL.parse returns null instead of throwing', () => {
    expect(URL.parse('https://example.com/a')?.pathname).toBe('/a');
    expect(URL.parse('not a url')).toBeNull();
    expect(URL.canParse('not a url')).toBe(false);
    expect(URL.canParse('/x', 'https://example.com')).toBe(true);
  });

  it('TouchEvent and ResizeObserver exist so feature tests do not throw', () => {
    expect(typeof TouchEvent).toBe('function');
    expect(typeof ResizeObserver).toBe('function');
    expect(() => new MouseEvent('click') instanceof TouchEvent).not.toThrow();
  });

  it('Object.hasOwn exists', () => {
    expect(Object.hasOwn({ a: 1 }, 'a')).toBe(true);
    expect(Object.hasOwn({ a: 1 }, 'toString')).toBe(false);
  });
});
