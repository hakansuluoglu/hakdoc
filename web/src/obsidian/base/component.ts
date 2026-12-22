import type * as O from 'obsidian';
import type { EventRefInternal } from './events';

export class Component implements O.Component {
  /** Read by plugins (`if (this._loaded)`); cleared before any unload work starts. */
  _loaded: boolean;
  /** Cleanup callbacks, run last-registered-first on unload. */
  _events: Array<() => unknown>;
  /** Child components, unloaded last-added-first. */
  _children: Component[];

  constructor() {
    this._loaded = false;
    this._events = [];
    this._children = [];
  }

  /**
   * Typed `void` upstream, but when `onload` or a child's `load` returns something truthy the result
   * is a promise for all of them, which is what lets callers await an async `onload`.
   */
  load(): void | Promise<unknown> {
    if (this._loaded) return;
    this._loaded = true;
    const pending: unknown[] = [];
    const own = this.onload() as unknown;
    if (own) pending.push(own);
    for (const child of this._children.slice()) {
      const result = child.load() as unknown;
      if (result) pending.push(result);
    }
    if (pending.length > 0) return Promise.all(pending);
  }

  onload(): void {}

  unload(): void {
    if (!this._loaded) return;
    this._loaded = false;
    let child: Component | undefined;
    while ((child = this._children.pop())) guarded(() => child!.unload());
    let cleanup: (() => unknown) | undefined;
    while ((cleanup = this._events.pop())) guarded(cleanup);
    this.onunload();
  }

  onunload(): void {}

  addChild<T extends O.Component>(component: T): T {
    this._children.push(component as unknown as Component);
    if (this._loaded) component.load();
    return component;
  }

  removeChild<T extends O.Component>(component: T): T {
    const index = this._children.indexOf(component as unknown as Component);
    if (index !== -1) {
      this._children.splice(index, 1);
      component.unload();
    }
    return component;
  }

  register(cb: () => any): void {
    this._events.push(cb);
  }

  registerEvent(eventRef: O.EventRef): void {
    const ref = eventRef as EventRefInternal;
    this.register(() => ref.e.offref(ref));
  }

  registerDomEvent<K extends keyof WindowEventMap>(el: Window, type: K, callback: (this: HTMLElement, ev: WindowEventMap[K]) => any, options?: boolean | AddEventListenerOptions): void;
  registerDomEvent<K extends keyof DocumentEventMap>(el: Document, type: K, callback: (this: HTMLElement, ev: DocumentEventMap[K]) => any, options?: boolean | AddEventListenerOptions): void;
  registerDomEvent<K extends keyof HTMLElementEventMap>(el: HTMLElement, type: K, callback: (this: HTMLElement, ev: HTMLElementEventMap[K]) => any, options?: boolean | AddEventListenerOptions): void;
  registerDomEvent(el: EventTarget, type: string, callback: EventListener, options?: boolean | AddEventListenerOptions): void {
    el.addEventListener(type, callback, options);
    this.register(() => el.removeEventListener(type, callback, options));
  }

  /** Not in the typings: unregisters a `Scope.register` handler on unload (plugin-loader §5.1). */
  registerScopeEvent(handler: O.KeymapEventHandler): void {
    this.register(() => handler.scope.unregister(handler));
  }

  registerInterval(id: number): number {
    this.register(() => clearInterval(id));
    return id;
  }
}

// Deliberate deviation (plugin-loader §8): upstream lets a throwing cleanup abort the rest of the
// unload, which leaks every listener registered before it. We log and carry on, still strictly LIFO.
function guarded(step: () => unknown): void {
  try {
    step();
  } catch (error) {
    console.error(error);
  }
}
