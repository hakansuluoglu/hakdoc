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

export class Events implements O.Events {
  /** Listener store: event name -> refs in registration order. An emptied list is deleted, not kept. */
  _: Record<string, EventRefInternal[]>;

  constructor() {
    this._ = {};
  }

  on(name: string, callback: (...data: any[]) => unknown, ctx?: any): O.EventRef {
    // Lazily re-created so objects that borrow the prototype without running the constructor still work.
    const store = this._ ?? (this._ = {});
    const ref: EventRefInternal = { e: this, name, fn: callback, ctx };
    (store[name] ?? (store[name] = [])).push(ref);
    return ref;
  }

  off(name: string, callback: (...data: any[]) => unknown): void {
    const list = this._?.[name];
    if (!list) return;
    // Called without a function it drops every listener of that name.
    const kept = callback ? list.filter((ref) => ref.fn !== callback) : [];
    if (kept.length > 0) this._[name] = kept;
    else delete this._[name];
  }

  offref(ref: O.EventRef): void {
    if (!ref) return;
    const { name } = ref as EventRefInternal;
    const list = this._?.[name];
    if (!list) return;
    const kept = list.filter((other) => other !== ref);
    if (kept.length > 0) this._[name] = kept;
    else delete this._[name];
  }

  trigger(name: string, ...data: unknown[]): void {
    const list = this._?.[name];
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
