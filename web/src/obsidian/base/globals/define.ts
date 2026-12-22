// The four definition styles of globals-and-dom §2. Which style a helper uses is observable
// (enumerability, whether a native implementation wins), so every installer names it explicitly.

/** The window of one realm, with its constructors reachable as properties. */
export type Realm = Window & typeof globalThis;

type Target = object;

/** S1: define only when the target has no truthy property of that name; non-enumerable, writable, configurable. */
export function defineIfFalsy(target: Target, name: string, value: unknown): void {
  if ((target as Record<string, unknown>)[name]) return;
  Object.defineProperty(target, name, { value, enumerable: false, writable: true, configurable: true });
}

/** S2: getter only, non-enumerable, configurable. Assignment throws in strict mode. */
export function defineGetter(target: Target, name: string, get: (this: any) => unknown): void {
  Object.defineProperty(target, name, { get, enumerable: false, configurable: true });
}

/** S3: plain assignment; enumerable and always overwrites. */
export function assign(target: Target, name: string, value: unknown): void {
  (target as Record<string, unknown>)[name] = value;
}

/** S4: plain assignment, only when the name is absent. */
export function assignIfAbsent(target: Target, name: string, value: unknown): void {
  if (name in target) return;
  (target as Record<string, unknown>)[name] = value;
}
