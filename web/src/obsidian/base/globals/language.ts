// Language-level additions (globals-and-dom §3). Everything on Array/String prototypes is
// non-enumerable: plugins run `for...in` over arrays.
import { assignIfAbsent, defineIfFalsy, type Realm } from './define';

const hasOwnProperty = Object.prototype.hasOwnProperty;

export function installLanguage(win: Realm): void {
  const { Object: ObjectCtor, Array: ArrayCtor, Math: MathObj, String: StringCtor, Number: NumberCtor } = win;

  defineIfFalsy(ObjectCtor, 'isEmpty', (object: unknown): boolean => {
    // `for...in` over null/undefined simply does not iterate, so those count as empty.
    for (const key in object as object) {
      if (hasOwnProperty.call(object, key)) return false;
    }
    return true;
  });

  assignIfAbsent(ObjectCtor, 'hasOwn', (object: unknown, key: PropertyKey): boolean => hasOwnProperty.call(ObjectCtor(object), key));

  assignIfAbsent(ObjectCtor, 'each', (object: Record<string, unknown>, callback: (value: unknown, key: string) => unknown, context?: unknown): boolean => {
    for (const key in object) {
      if (!hasOwnProperty.call(object, key)) continue;
      // Only a strict `false` stops the walk; `0` and `undefined` do not.
      if (callback.call(context, object[key], key) === false) return false;
    }
    return true;
  });

  assignIfAbsent(ArrayCtor, 'combine', (arrays: unknown[][]): unknown[] => {
    const result: unknown[] = [];
    for (const inner of arrays) {
      for (const item of inner) result.push(item);
    }
    return result;
  });

  const arrayProto = ArrayCtor.prototype as unknown[];
  defineIfFalsy(arrayProto, 'first', function (this: unknown[]) {
    return this.length > 0 ? this[0] : undefined;
  });
  defineIfFalsy(arrayProto, 'last', function (this: unknown[]) {
    return this.length > 0 ? this[this.length - 1] : undefined;
  });
  // The very same function object as `includes`, not a wrapper.
  defineIfFalsy(arrayProto, 'contains', arrayProto.includes);
  defineIfFalsy(arrayProto, 'remove', function (this: unknown[], target: unknown): void {
    for (let i = this.length - 1; i >= 0; i--) {
      if (this[i] === target) this.splice(i, 1);
    }
  });
  defineIfFalsy(arrayProto, 'shuffle', function (this: unknown[]) {
    for (let i = this.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const swap = this[i];
      this[i] = this[j];
      this[j] = swap;
    }
    return this;
  });
  defineIfFalsy(arrayProto, 'unique', function (this: unknown[]) {
    return ArrayCtor.from(new Set(this));
  });
  // Native since ES2023; only older Safari needs this.
  defineIfFalsy(arrayProto, 'findLastIndex', function (this: unknown[], predicate: (value: unknown, index: number, array: unknown[]) => unknown, thisArg?: unknown): number {
    for (let i = this.length - 1; i >= 0; i--) {
      if (predicate.call(thisArg, this[i], i, this)) return i;
    }
    return -1;
  });

  defineIfFalsy(MathObj, 'clamp', (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max));
  defineIfFalsy(MathObj, 'square', (value: number): number => value * value);

  defineIfFalsy(StringCtor, 'isString', (obj: unknown): boolean => typeof obj === 'string' || obj instanceof StringCtor);
  const stringProto = StringCtor.prototype as unknown as Record<string, unknown>;
  defineIfFalsy(stringProto, 'contains', stringProto.includes);
  defineIfFalsy(stringProto, 'format', function (this: string, ...args: unknown[]): string {
    // The digits index `args` as written, so `{00}` looks up the missing key "00" and stays verbatim.
    return this.replace(/\{(\d+)\}/g, (placeholder, index: string) => {
      const value = (args as unknown as Record<string, unknown>)[index];
      return value !== undefined ? String(value) : placeholder;
    });
  });

  defineIfFalsy(NumberCtor, 'isNumber', (obj: unknown): boolean => typeof obj === 'number');
  defineIfFalsy(win, 'isBoolean', (obj: unknown): boolean => typeof obj === 'boolean');
}
