// Node / Element / HTMLElement / SVGElement / DocumentFragment helpers (globals-and-dom §4, §5).
// None of the mutators returns `this`: plugins that chain them are already broken upstream, and
// plugins that test the return value must see `undefined` here too.
import { assign, assignIfAbsent, defineGetter, defineIfFalsy, type Realm } from './define';

type AnyEl = HTMLElement & Record<string, any>;

function isNode(value: unknown): value is Node {
  // Duck-typed so that nodes from another realm count too.
  return typeof value === 'object' && value !== null && typeof (value as Node).nodeType === 'number';
}

export function installDom(win: Realm): void {
  installNode(win);
  installElement(win);
  installHtmlElement(win);
  installStyleHelpers(win);
  installFragment(win);
}

function installNode(win: Realm): void {
  const doc = win.document;
  const proto = win.Node.prototype;

  assign(proto, 'detach', function (this: Node): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  });

  assign(proto, 'empty', function (this: Node): void {
    while (this.lastChild) this.removeChild(this.lastChild);
  });

  assign(proto, 'insertAfter', function <T extends Node>(this: Node, node: T, child: Node | null | undefined): T {
    // A falsy reference child (null or undefined) means "insert at the start".
    if (child) this.insertBefore(node, child.nextSibling);
    else this.insertBefore(node, this.firstChild);
    return node;
  });

  assign(proto, 'indexOf', function (this: Node, other: Node): number {
    return Array.prototype.indexOf.call(this.childNodes, other);
  });

  assign(proto, 'setChildrenInPlace', function (this: Node, children: Node[]): void {
    // One forward pass: children that are already at the cursor stay untouched (keeps focus, scroll
    // position and iframes alive); strangers are removed when the cursor reaches them.
    const wanted = new Set(children);
    let cursor = this.firstChild;
    for (const child of children) {
      while (cursor && !wanted.has(cursor)) {
        const next = cursor.nextSibling;
        this.removeChild(cursor);
        cursor = next;
      }
      if (child === cursor) cursor = cursor.nextSibling;
      else this.insertBefore(child, cursor);
    }
    while (cursor) {
      const next = cursor.nextSibling;
      this.removeChild(cursor);
      cursor = next;
    }
  });

  assign(proto, 'appendText', function (this: Node, val: string): void {
    this.appendChild(doc.createTextNode(String(val)));
  });

  assign(proto, 'instanceOf', function (this: Node, type: Function): boolean {
    if (this instanceof type) return true;
    // Name-based fallback: the same-named constructor of the window the node lives in, then of the
    // window that created it.
    const local = (this.win as unknown as Record<string, unknown>)[type.name];
    if (typeof local === 'function' && this instanceof local) return true;
    const original = (this.constructorWin as unknown as Record<string, unknown>)[type.name];
    return typeof original === 'function' && this instanceof original;
  });

  // For a Document node `ownerDocument` is null, so `anyDocument.doc` is this realm's document.
  defineGetter(proto, 'doc', function (this: Node): Document {
    return this.ownerDocument || doc;
  });
  defineGetter(proto, 'win', function (this: Node & { doc: Document }): Window {
    return this.doc.defaultView || win;
  });
  assign(proto, 'constructorWin', win);
}

function installElement(win: Realm): void {
  const proto = win.Element.prototype;

  assign(proto, 'getText', function (this: Element): string {
    return this.textContent as string;
  });

  assign(proto, 'setText', function (this: AnyEl, val: unknown): void {
    if (isNode(val)) {
      this.empty();
      this.appendChild(val);
    } else {
      // Explicit String(): assigning null to textContent would clear it, upstream shows "null".
      this.textContent = String(val);
    }
  });

  assign(proto, 'addClass', function (this: Element, ...classes: string[]): void {
    // One token at a time, so an invalid token throws after the earlier ones were added.
    for (const cls of classes) this.classList.add(cls);
  });

  assign(proto, 'addClasses', function (this: AnyEl, classes: string[]): void {
    // Through apply on purpose: a null/undefined list is then simply "no arguments".
    this.addClass.apply(this, classes);
  });

  assign(proto, 'removeClass', function (this: Element, ...classes: string[]): void {
    for (const cls of classes) this.classList.remove(cls);
  });

  assign(proto, 'removeClasses', function (this: Element, classes: string[]): void {
    // No null guard: `removeClasses(null)` throws a TypeError upstream (asymmetric with addClasses).
    for (const cls of classes) this.classList.remove(cls);
  });

  assign(proto, 'toggleClass', function (this: AnyEl, classes: string | string[], value: boolean): void {
    const list = Array.isArray(classes) ? classes : [classes];
    // Add-or-remove by truthiness, not a flip: an omitted value removes.
    if (value) this.addClasses(list);
    else this.removeClasses(list);
  });

  assign(proto, 'hasClass', function (this: Element, cls: string): boolean {
    return this.classList.contains(cls);
  });

  assign(proto, 'setAttr', function (this: Element, name: string, value: string | number | boolean | null): void {
    // Only null removes; `false` and `undefined` are stringified and stay.
    if (value === null) this.removeAttribute(name);
    else this.setAttribute(name, String(value));
  });

  assign(proto, 'setAttrs', function (this: AnyEl, obj: Record<string, string | number | boolean | null>): void {
    if (!obj) return;
    for (const key of Object.keys(obj)) this.setAttr(key, obj[key] as string | null);
  });

  // The same function object as getAttribute.
  assign(proto, 'getAttr', proto.getAttribute);

  defineIfFalsy(proto, 'matchParent', function (this: Element, selector: string, lastParent?: Element): Element | null {
    let el: Element | null = this;
    while (el) {
      if (el.matches(selector)) return el;
      // `lastParent` is still tested above; the walk stops after it.
      if (el === lastParent) return null;
      el = el.parentElement;
    }
    return null;
  });

  assign(proto, 'getCssPropertyValue', function (this: Element, property: string, pseudoElement?: string): string {
    return win.getComputedStyle(this, pseudoElement).getPropertyValue(property).trim();
  });

  defineIfFalsy(proto, 'isActiveElement', function (this: Element): boolean {
    let el: Element = this;
    for (;;) {
      const owner = el.ownerDocument;
      if (!owner || owner.activeElement !== el) return false;
      const view = owner.defaultView;
      let frame: Element | null = null;
      try {
        frame = view?.frameElement ?? null;
      } catch {
        frame = null; // cross-origin parent
      }
      if (!frame) return view === (win as Window).activeWindow;
      el = frame;
    }
  });

  assign(proto, 'find', function (this: Element, selector: string): Element | null {
    return this.querySelector(selector);
  });
  assign(proto, 'findAll', function (this: Element, selector: string): Element[] {
    return Array.from(this.querySelectorAll(selector));
  });
  assign(proto, 'findAllSelf', function (this: Element, selector: string): Element[] {
    const found: Element[] = Array.from(this.querySelectorAll(selector));
    if (this.matches(selector)) found.unshift(this);
    return found;
  });
}

function installHtmlElement(win: Realm): void {
  const proto = win.HTMLElement.prototype;

  assignIfAbsent(proto, 'hide', function (this: HTMLElement): void {
    const display = this.style.display;
    if (display === 'none') return;
    this.style.display = 'none';
    // Only the inline value is remembered; a stylesheet value comes back by clearing the inline one.
    if (display) this.setAttribute('data-display', display);
    else this.removeAttribute('data-display');
  });

  assignIfAbsent(proto, 'show', function (this: HTMLElement): void {
    if (this.style.display !== 'none') return;
    this.style.display = this.getAttribute('data-display') || '';
    this.removeAttribute('data-display');
  });

  assignIfAbsent(proto, 'toggle', function (this: AnyEl, show: boolean): void {
    if (show) this.show();
    else this.hide();
  });

  assignIfAbsent(proto, 'toggleVisibility', function (this: HTMLElement, visible: boolean): void {
    this.style.visibility = visible ? '' : 'hidden';
  });

  defineIfFalsy(proto, 'isShown', function (this: HTMLElement): boolean {
    return !!this.offsetParent;
  });

  const padding = (value: string): number => parseFloat(value) || 0;
  defineGetter(proto, 'innerWidth', function (this: HTMLElement): number {
    const style = win.getComputedStyle(this);
    return this.scrollWidth - padding(style.paddingLeft) - padding(style.paddingRight);
  });
  defineGetter(proto, 'innerHeight', function (this: HTMLElement): number {
    const style = win.getComputedStyle(this);
    return this.scrollHeight - padding(style.paddingTop) - padding(style.paddingBottom);
  });

  defineIfFalsy(proto, 'addEventListeners', function (this: HTMLElement, listeners: Record<string, unknown>): void {
    for (const key of Object.keys(listeners)) {
      const listener = listeners[key];
      if (typeof listener === 'function') this.addEventListener(key, listener as EventListener);
    }
  });
}

function installStyleHelpers(win: Realm): void {
  function setCssStyles(this: HTMLElement | SVGElement, styles: Record<string, unknown>): void {
    if (!styles) return;
    const style = this.style as unknown as Record<string, unknown>;
    // Property assignment: camelCase works, custom properties (`--x`) are silently ignored.
    for (const key of Object.keys(styles)) style[key] = styles[key];
  }
  function setCssProps(this: HTMLElement | SVGElement, props: Record<string, string>): void {
    if (!props) return;
    // setProperty: dashed names and custom properties work, camelCase is ignored, null/'' removes.
    for (const key of Object.keys(props)) this.style.setProperty(key, props[key] as string);
  }
  for (const proto of [win.HTMLElement.prototype, win.SVGElement.prototype]) {
    defineIfFalsy(proto, 'setCssStyles', setCssStyles);
    defineIfFalsy(proto, 'setCssProps', setCssProps);
  }
}

function installFragment(win: Realm): void {
  const proto = win.DocumentFragment.prototype;
  // No findAllSelf on fragments.
  assign(proto, 'find', function (this: DocumentFragment, selector: string): Element | null {
    return this.querySelector(selector);
  });
  assign(proto, 'findAll', function (this: DocumentFragment, selector: string): Element[] {
    return Array.from(this.querySelectorAll(selector));
  });
}
