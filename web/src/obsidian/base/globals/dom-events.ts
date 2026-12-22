// Event helpers and event-object extensions (globals-and-dom §7, §8).
import { assign, defineGetter, type Realm } from './define';

type Host = (HTMLElement | Document) & { _EVENTS?: Record<string, DelegatedListener[]> };

interface DelegatedListener {
  selector: string;
  listener: Function;
  options?: boolean | AddEventListenerOptions;
  /** The wrapper that was actually handed to addEventListener. */
  callback: EventListener;
}

export function installDomEvents(win: Realm): void {
  installDelegation(win);
  installElementEvents(win);
  installEventExtensions(win);
}

function installDelegation(win: Realm): void {
  function on(this: Host, type: string, selector: string, listener: Function, options?: boolean | AddEventListenerOptions): void {
    const host = this;
    // Lazily created own, enumerable bookkeeping that plugins and devtools can read.
    const events = host._EVENTS ?? (host._EVENTS = {});
    const list = events[type] ?? (events[type] = []);
    const callback: EventListener = (event) => {
      const target = event.target as (Element & Record<string, any>) | null;
      // Text-node targets are ignored; the innermost match between target and host (inclusive) wins.
      if (!target || target.nodeType !== 1 || typeof target.matchParent !== 'function') return;
      const match = target.matchParent(selector, event.currentTarget as Element);
      if (match) listener.call(host, event, match);
    };
    // No de-duplication: registering the same triple twice calls the listener twice.
    list.push({ selector, listener, options, callback });
    host.addEventListener(type, callback, options);
  }

  function off(this: Host, type: string, selector: string, listener: Function, options?: boolean | AddEventListenerOptions): void {
    const list = this._EVENTS?.[type];
    if (!list) return;
    // `options` is compared by identity, so an equal-looking fresh object does not match. The
    // emptied array is left in place.
    this._EVENTS![type] = list.filter((entry) => {
      if (entry.selector !== selector || entry.listener !== listener || entry.options !== options) return true;
      this.removeEventListener(type, entry.callback, options);
      return false;
    });
  }

  const targets: object[] = [win.HTMLElement.prototype, win.Document.prototype];
  // In a browser `document` inherits from Document.prototype. happy-dom (the unit-test DOM) builds
  // its document from a class outside that chain, so there the document's own prototype is patched too.
  if (!(win.document instanceof win.Document)) targets.push(Object.getPrototypeOf(win.document) as object);
  for (const proto of targets) {
    assign(proto, 'on', on);
    assign(proto, 'off', off);
  }
}

function installElementEvents(win: Realm): void {
  const proto = win.HTMLElement.prototype;
  // Registrations per element, kept outside the element.
  const insertListeners = new WeakMap<HTMLElement, number>();

  assign(proto, 'onClickEvent', function (this: HTMLElement, listener: EventListener, options?: boolean | AddEventListenerOptions): void {
    this.addEventListener('click', listener, options);
    this.addEventListener('auxclick', listener, options);
  });

  assign(proto, 'trigger', function (this: HTMLElement, eventType: string): void {
    // A plain Event even for 'click', created in the installing realm.
    this.dispatchEvent(new win.Event(eventType, { bubbles: true, cancelable: false }));
  });

  assign(proto, 'onNodeInserted', function (this: HTMLElement & Record<string, any>, listener: () => unknown, once?: boolean): () => void {
    const el = this;
    const handler = (event: Event): void => {
      // Needs the `node-inserted` keyframes of node-inserted.css; bubbled events from descendants
      // and insertions into a hidden subtree are ignored.
      if ((event as AnimationEvent).animationName !== 'node-inserted' || event.target !== el || !el.isShown()) return;
      if (once) unregister();
      listener();
    };
    // Not guarded against a second call, like upstream.
    const unregister = (): void => {
      el.removeEventListener('animationstart', handler);
      const remaining = (insertListeners.get(el) ?? 0) - 1;
      insertListeners.set(el, remaining);
      if (remaining <= 0) el.removeClass('node-insert-event');
    };
    insertListeners.set(el, (insertListeners.get(el) ?? 0) + 1);
    el.addClass('node-insert-event');
    el.addEventListener('animationstart', handler);
    return unregister;
  });

  assign(proto, 'onWindowMigrated', function (this: HTMLElement & Record<string, any>, listener: (win: Window) => unknown): () => void {
    let current: Window = this.win;
    return this.onNodeInserted(() => {
      const next: Window = this.win;
      if (next === current) return;
      current = next;
      listener(next);
    });
  });
}

function installEventExtensions(win: Realm): void {
  // UIEvent only: plain Event, CustomEvent, ClipboardEvent and AnimationEvent do not get these.
  const proto = win.UIEvent.prototype;

  defineGetter(proto, 'targetNode', function (this: UIEvent): EventTarget | null {
    return this.target;
  });
  // Synthetic events have no view; they belong to the realm that defined the getter.
  defineGetter(proto, 'win', function (this: UIEvent): Window {
    return this.view || win;
  });
  defineGetter(proto, 'doc', function (this: UIEvent & { win: Window }): Document {
    return this.win.document;
  });
  assign(proto, 'instanceOf', function (this: UIEvent, type: Function): boolean {
    if (this instanceof type) return true;
    const view = this.view as (Window & Record<string, any>) | null;
    if (!view) return false;
    const local = view[type.name];
    return typeof local === 'function' && local !== type && this instanceof local;
  });

  // Declared by the 1.16 typings only; mirrors Node.prototype.constructorWin.
  assign(win.Event.prototype, 'constructorWin', win);
}
