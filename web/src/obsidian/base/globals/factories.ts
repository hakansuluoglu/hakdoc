// Element factories and their option bags (globals-and-dom §6). The order of the steps in `createEl`
// is observable (callback before attach, listeners after) and plugins depend on it.
import { assign, type Realm } from './define';

const SVG_NS = 'http://www.w3.org/2000/svg';

type Info = Record<string, any>;

export interface Factories {
  createEl(tag: string, o?: Info | string | null, callback?: (el: any) => void): HTMLElement;
  createSvg(tag: string, o?: Info | string | null, callback?: (el: any) => void): SVGElement;
  createFragment(callback?: (el: DocumentFragment) => void): DocumentFragment;
}

/**
 * Builds the factories of one realm. Nodes always come from that realm's document, also when the
 * receiver of `node.createEl` lives in another document (appending then adopts the node).
 */
export function createFactories(win: Realm): Factories {
  const doc = win.document;

  function attach(el: Element, info: Info): void {
    const parent = info.parent as Node | undefined;
    if (!parent) return;
    // A document cannot take a second element child, so appending to it can only throw. Plugins
    // call `el.ownerDocument.createDiv()` to get a detached element and place it themselves
    // (Tasks measures the keyboard allowance of its task editor this way).
    if (parent.nodeType === 9) return;
    if (info.prepend) parent.insertBefore(el, parent.firstChild);
    else parent.appendChild(el);
  }

  function createEl(tag: string, o?: Info | string | null, callback?: (el: any) => void): HTMLElement {
    const el = doc.createElement(tag) as HTMLElement & Info;
    if (typeof o === 'string') o = { cls: o };
    const info: Info | undefined = o || undefined;
    if (info) {
      const { cls, text, attr, title, value, type, placeholder, href } = info;
      const name = el.localName;
      // An empty array is truthy, so it leaves an empty `class` attribute behind.
      if (cls) el.className = Array.isArray(cls) ? cls.join(' ') : cls;
      if (text) el.setText(text);
      // After `cls`, so `attr.class` overrides it.
      if (attr) el.setAttrs(attr);
      if (title !== undefined) el.title = title;
      if (value !== undefined && (name === 'input' || name === 'select' || name === 'option')) el.value = value;
      if (type) {
        if (name === 'input') el.type = type;
        else if (name === 'style') el.setAttribute('type', type);
      }
      if (placeholder && name === 'input') el.placeholder = placeholder;
      if (href && (name === 'a' || name === 'link' || name === 'base')) el.href = href;
    }
    if (callback) callback(el);
    if (info) {
      attach(el, info);
      // Undeclared shorthand: `onclick` listens for `click`, `onFoo` for `Foo` (remainder verbatim).
      for (const key of Object.keys(info)) {
        const listener = info[key];
        if (key.startsWith('on') && typeof listener === 'function') el.addEventListener(key.substring(2), listener);
      }
    }
    return el;
  }

  function createSvg(tag: string, o?: Info | string | null, callback?: (el: any) => void): SVGElement {
    const el = doc.createElementNS(SVG_NS, tag) as SVGElement;
    if (typeof o === 'string') o = { cls: o };
    const info: Info | undefined = o || undefined;
    if (info) {
      const { cls, attr } = info;
      if (cls) {
        // Deviation: the reference adds a string as one token and throws on a space. Splitting is what
        // the typings document and a strict superset of what works upstream.
        const tokens: string[] = Array.isArray(cls) ? cls : String(cls).split(/\s+/).filter(Boolean);
        for (const token of tokens) el.classList.add(token);
      }
      if (attr) el.setAttrs(attr);
    }
    if (callback) callback(el);
    if (info) attach(el, info);
    return el;
  }

  function createFragment(callback?: (el: DocumentFragment) => void): DocumentFragment {
    const fragment = doc.createDocumentFragment();
    if (callback) callback(fragment);
    return fragment;
  }

  return { createEl, createSvg, createFragment };
}

/** Normalises the options of the `node.createX` methods: the receiver always becomes the parent. */
function withParent(o: Info | string | null | undefined, parent: Node): Info {
  if (typeof o === 'string') o = { cls: o };
  const info: Info = o || {};
  // Written onto the caller's own object, as upstream does; an explicit `parent` is overridden.
  info.parent = parent;
  return info;
}

export function installFactories(win: Realm, factories: Factories): void {
  const { createEl, createSvg, createFragment } = factories;
  const doc = win.document;

  assign(win, 'createEl', createEl);
  assign(win, 'createDiv', (o?: Info | string, callback?: (el: any) => void) => createEl('div', o, callback));
  assign(win, 'createSpan', (o?: Info | string, callback?: (el: any) => void) => createEl('span', o, callback));
  assign(win, 'createSvg', createSvg);
  assign(win, 'createFragment', createFragment);
  // Always the realm's own document, never `activeDocument`.
  assign(win, 'fish', (selector: string) => doc.querySelector(selector));
  assign(win, 'fishAll', (selector: string) => Array.from(doc.querySelectorAll(selector)));

  const nodeProto = win.Node.prototype;
  assign(nodeProto, 'createEl', function (this: Node, tag: string, o?: Info | string, callback?: (el: any) => void) {
    return createEl(tag, withParent(o, this), callback);
  });
  assign(nodeProto, 'createDiv', function (this: Node & Info, o?: Info | string, callback?: (el: any) => void) {
    return this.createEl('div', o, callback);
  });
  assign(nodeProto, 'createSpan', function (this: Node & Info, o?: Info | string, callback?: (el: any) => void) {
    return this.createEl('span', o, callback);
  });
  assign(nodeProto, 'createSvg', function (this: Node, tag: string, o?: Info | string, callback?: (el: any) => void) {
    return createSvg(tag, withParent(o, this), callback);
  });
}
