import type * as O from 'obsidian';

/**
 * Shape of the object `Events.on` returns. The public typings keep `EventRef` opaque, but plugins and
 * `Component.registerEvent` read these four fields (plugin-loader §5.1).
 */
export interface EventRefInternal extends O.EventRef {
  e: Events;
  name: string;
  fn: (...data: any[]) => unknown;
  ctx: unknown;
}

type Store = Record<string, EventRefInternal[]>;

const hasOwn = Object.prototype.hasOwnProperty;

// The store is a plain object (plugins read `_`), so a name such as `toString` or `constructor`
// also resolves to an inherited member. Only own properties are listener lists.
function getList(store: Store | undefined, name: string): EventRefInternal[] | undefined {
  return store && hasOwn.call(store, name) ? store[name] : undefined;
}

// defineProperty instead of assignment: assigning `__proto__` would swap the prototype.
function setList(store: Store, name: string, list: EventRefInternal[]): void {
  Object.defineProperty(store, name, { value: list, enumerable: true, writable: true, configurable: true });
}

export class Events implements O.Events {
  /** Listener store: event name -> refs in registration order. An emptied list is deleted, not kept. */
  _: Store;

  constructor() {
    this._ = {};
  }

  on(name: string, callback: (...data: any[]) => unknown, ctx?: any): O.EventRef {
    // Lazily re-created so objects that borrow the prototype without running the constructor still work.
    const store = this._ ?? (this._ = {});
    const ref: EventRefInternal = { e: this, name, fn: callback, ctx };
    const list = getList(store, name);
    if (list) list.push(ref);
    else setList(store, name, [ref]);
    return ref;
  }

  off(name: string, callback: (...data: any[]) => unknown): void {
    const list = getList(this._, name);
    if (!list) return;
    // Called without a function it drops every listener of that name.
    const kept = callback ? list.filter((ref) => ref.fn !== callback) : [];
    if (kept.length > 0) setList(this._, name, kept);
    else delete this._[name];
  }

  offref(ref: O.EventRef): void {
    if (!ref) return;
    const { name } = ref as EventRefInternal;
    const list = getList(this._, name);
    if (!list) return;
    const kept = list.filter((other) => other !== ref);
    if (kept.length > 0) setList(this._, name, kept);
    else delete this._[name];
  }

  trigger(name: string, ...data: unknown[]): void {
    const list = getList(this._, name);
    if (!list) return;
    // Snapshot: listeners added during this pass wait for the next trigger, removed ones still run.
    for (const ref of list.slice()) this.tryTrigger(ref, data);
  }

  tryTrigger(evt: O.EventRef, args: unknown[]): void {
    const ref = evt as EventRefInternal;
    try {
      ref.fn.apply(ref.ctx, args);
    } catch (error) {
      // Rethrown on a later task so one bad listener cannot stop the others, yet still reaches the console.
      setTimeout(() => {
        throw error;
      }, 0);
    }
  }
}
