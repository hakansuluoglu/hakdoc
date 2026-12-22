// Vectors from design/compat/globals-and-dom.md §15 ("Node / Element") and the tables of §4-5.
//
// happy-dom has no layout and a lenient DOMTokenList, so these recorded vectors cannot run here and
// need a real browser: `addClass('a b')` throwing, `isShown()` / `innerWidth` on real boxes, and
// `setCssProps({'--x': null})` removing the property (happy-dom stores the string "null").
import { afterEach, describe, expect, it } from 'vitest';

const descriptor = (target: object, name: string): PropertyDescriptor | undefined => Object.getOwnPropertyDescriptor(target, name);

function tree(): { parent: HTMLElement; a: HTMLElement; b: HTMLElement; c: HTMLElement } {
  const parent = createEl('div');
  const a = parent.createEl('i', { text: 'a' });
  const b = parent.createEl('i', { text: 'b' });
  const c = parent.createEl('i', { text: 'c' });
  return { parent, a, b, c };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('Node.prototype', () => {
  it('detach removes the node and is safe to repeat', () => {
    const node = document.body.createEl('p');
    expect(document.body.contains(node)).toBe(true);
    expect(node.detach()).toBeUndefined();
    expect(document.body.contains(node)).toBe(false);
    expect(() => node.detach()).not.toThrow();
  });

  it('empty removes every child node', () => {
    const parent = createEl('p');
    parent.createEl('strong');
    parent.appendText('text');
    parent.appendChild(document.createComment('c'));
    expect(parent.empty()).toBeUndefined();
    expect(parent.childNodes.length).toBe(0);
  });

  it('insertAfter inserts after the child and returns the node', () => {
    const { parent, b } = tree();
    const n = createEl('em', { text: '4' });
    expect(parent.insertAfter(n, b)).toBe(n);
    expect(parent.textContent).toBe('ab4c');
  });

  it('insertAfter with null or undefined prepends', () => {
    const { parent } = tree();
    const n1 = createEl('em', { text: '1' });
    const n2 = createEl('em', { text: '2' });
    expect(parent.insertAfter(n1, null)).toBe(n1);
    expect(parent.firstChild).toBe(n1);
    expect(parent.insertAfter(n2, undefined as never)).toBe(n2);
    expect(parent.firstChild).toBe(n2);
  });

  it('insertAfter the last child appends', () => {
    const { parent, c } = tree();
    const n = createEl('em');
    parent.insertAfter(n, c);
    expect(parent.lastChild).toBe(n);
  });

  it('indexOf counts all node types and returns -1 for strangers', () => {
    const parent = createEl('p');
    parent.appendText('t');
    const el = parent.createEl('b');
    expect(parent.indexOf(el)).toBe(1);
    expect(parent.indexOf(createEl('i'))).toBe(-1);
    expect(parent.indexOf(null as never)).toBe(-1);
  });

  it('setChildrenInPlace reorders, inserts and removes', () => {
    const { parent, a, b, c } = tree();
    const d = createEl('i', { text: 'd' });
    expect(parent.setChildrenInPlace([c, a, d])).toBeUndefined();
    expect(Array.from(parent.childNodes)).toEqual([c, a, d]);
    expect(b.parentNode).toBeNull();
  });

  it('setChildrenInPlace leaves children that keep their relative position untouched', () => {
    const { parent, a, b, c } = tree();
    const removed: Node[] = [];
    const added: Node[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        removed.push(...Array.from(record.removedNodes));
        added.push(...Array.from(record.addedNodes));
      }
    });
    observer.observe(parent, { childList: true });
    parent.setChildrenInPlace([a, c]);
    for (const record of observer.takeRecords()) {
      removed.push(...Array.from(record.removedNodes));
      added.push(...Array.from(record.addedNodes));
    }
    observer.disconnect();
    // Recorded upstream: exactly one removal and zero insertions.
    expect(removed).toEqual([b]);
    expect(added).toEqual([]);
    expect(Array.from(parent.childNodes)).toEqual([a, c]);
  });

  it('setChildrenInPlace([]) empties and the typings example holds', () => {
    const { parent } = tree();
    parent.setChildrenInPlace([]);
    expect(parent.childNodes.length).toBe(0);
    const p = createEl('p');
    const child1 = p.createEl('strong', { text: '1' });
    p.createEl('strong', { text: '2' });
    const child3 = createEl('strong', { text: '3' });
    p.setChildrenInPlace([child1, child3]);
    expect(p.outerHTML).toBe('<p><strong>1</strong><strong>3</strong></p>');
  });

  it('appendText appends a text node, stringifies, and is not chainable', () => {
    const div = createEl('div');
    div.createEl('strong', { text: 'foo' });
    expect(div.appendText('bar')).toBeUndefined();
    expect(div.outerHTML).toBe('<div><strong>foo</strong>bar</div>');
    const other = createEl('div');
    other.appendText(null as never);
    expect(other.textContent).toBe('null');
    other.appendText('<b>');
    expect(other.children.length).toBe(0);
  });

  it('doc / win / constructorWin', () => {
    const el = createEl('p');
    expect(el.doc).toBe(document);
    expect(el.win).toBe(window);
    expect(el.constructorWin).toBe(window);
    // A Document has no ownerDocument: `doc` is the realm's document.
    expect(document.doc).toBe(document);
    expect(document.win).toBe(window);
    expect(document.createTextNode('x').doc).toBe(document);
  });

  it('doc and win are getter-only and non-enumerable; constructorWin is a writable data property', () => {
    const doc = descriptor(Node.prototype, 'doc');
    expect(typeof doc?.get).toBe('function');
    expect(doc?.set).toBeUndefined();
    expect(doc?.enumerable).toBe(false);
    expect(descriptor(Node.prototype, 'win')?.set).toBeUndefined();
    expect(() => {
      (createEl('p') as { win: unknown }).win = null;
    }).toThrow(TypeError);
    expect(descriptor(Node.prototype, 'constructorWin')).toMatchObject({ value: window, writable: true });
  });

  it('instanceOf', () => {
    const el = createEl('p');
    expect(el.instanceOf(HTMLElement)).toBe(true);
    expect(el.instanceOf(HTMLParagraphElement)).toBe(true);
    expect(el.instanceOf(HTMLDivElement)).toBe(false);
    expect(document.createTextNode('x').instanceOf(Text)).toBe(true);
    // Name-based fallback: a look-alike constructor from "another realm" with the same name.
    const foreign = Object.defineProperty(function () {}, 'name', { value: 'HTMLElement' });
    expect(el instanceof foreign).toBe(false);
    expect(el.instanceOf(foreign as never)).toBe(true);
  });

  it('window itself is not a Node', () => {
    // `on` exists on window only as a native handler slot, never as our delegation helper.
    expect(typeof (window as unknown as Record<string, unknown>).detach).toBe('undefined');
    expect((window as unknown as Record<string, unknown>).doc).toBeUndefined();
  });
});

describe('Element.prototype', () => {
  it('getText / setText', () => {
    const el = createEl('p');
    el.createEl('strong', { text: 'foo' });
    el.createEl('strong', { text: 'bar' });
    expect(el.getText()).toBe('foobar');
    expect(el.setText('<i>x</i>')).toBeUndefined();
    expect(el.children.length).toBe(0);
    expect(el.textContent).toBe('<i>x</i>');
  });

  it('setText stringifies non-strings', () => {
    const el = createEl('p');
    el.setText(null as never);
    expect(el.textContent).toBe('null');
    el.setText(undefined as never);
    expect(el.textContent).toBe('undefined');
    el.setText(5 as never);
    expect(el.textContent).toBe('5');
  });

  it('setText with a fragment empties the element, moves the children and leaves the fragment empty', () => {
    const el = createEl('p', { text: 'old' });
    const fragment = createFragment();
    const strong = fragment.createEl('strong', { text: 'bar' });
    el.setText(fragment);
    expect(el.outerHTML).toBe('<p><strong>bar</strong></p>');
    expect(el.firstChild).toBe(strong);
    expect(fragment.childNodes.length).toBe(0);
    const em = createEl('em');
    el.setText(em as never);
    expect(Array.from(el.childNodes)).toEqual([em]);
  });

  it('addClass adds each argument as one token', () => {
    const el = createEl('p');
    expect(el.addClass('foo', 'bar')).toBeUndefined();
    expect(el.className).toBe('foo bar');
    el.addClass();
    expect(el.className).toBe('foo bar');
    const other = createEl('p');
    other.addClass(['a', 'b'] as never);
    expect(other.className).toBe('a,b');
  });

  it('addClasses(null) is a no-op; removeClasses(null) throws a TypeError', () => {
    const el = createEl('p', 'x');
    expect(() => el.addClasses(null as never)).not.toThrow();
    expect(() => el.addClasses(undefined as never)).not.toThrow();
    expect(el.className).toBe('x');
    el.addClasses(['foo', 'bar']);
    expect(el.className).toBe('x foo bar');
    expect(() => el.removeClasses(null as never)).toThrow(TypeError);
  });

  it('removeClass / removeClasses ignore unknown classes', () => {
    const el = createEl('p', 'foo bar');
    expect(el.removeClass('foo', 'baz')).toBeUndefined();
    expect(el.className).toBe('bar');
    el.addClass('foo');
    el.removeClasses(['foo', 'baz']);
    expect(el.className).toBe('bar');
  });

  it('toggleClass adds or removes by truthiness and is not a flip', () => {
    const el = createEl('p', 'a');
    (el.toggleClass as (cls: string) => void)('a');
    expect(el.hasClass('a')).toBe(false);
    (el.toggleClass as (cls: string) => void)('a');
    expect(el.hasClass('a')).toBe(false); // still removed: an omitted value never adds
    el.toggleClass('a', 1 as never);
    expect(el.hasClass('a')).toBe(true);
    el.toggleClass(['x', 'y'], true);
    expect(el.className).toBe('a x y');
    el.toggleClass(['x', 'y'], false);
    expect(el.className).toBe('a');
  });

  it('hasClass tests one token', () => {
    const el = createEl('p', 'a b');
    expect(el.hasClass('a')).toBe(true);
    expect(el.hasClass('c')).toBe(false);
    expect(el.hasClass('a b')).toBe(false);
  });

  it('setAttr removes only for null', () => {
    const el = createEl('p');
    expect(el.setAttr('data-foo', 'bar')).toBeUndefined();
    expect(el.getAttr('data-foo')).toBe('bar');
    el.setAttr('e', undefined as never);
    expect(el.getAttribute('e')).toBe('undefined');
    el.setAttr('f', false);
    expect(el.getAttribute('f')).toBe('false');
    el.setAttr('n', 3);
    expect(el.getAttribute('n')).toBe('3');
    el.setAttr('d', 'x');
    el.setAttr('d', null);
    expect(el.hasAttribute('d')).toBe(false);
  });

  it('setAttrs applies each key and tolerates null', () => {
    const el = createEl('p', { attr: { gone: 'x' } });
    el.setAttrs({ 'data-foo': 'bar', 'data-baz': 'qux', gone: null });
    expect(el.getAttr('data-foo')).toBe('bar');
    expect(el.getAttr('data-baz')).toBe('qux');
    expect(el.hasAttribute('gone')).toBe(false);
    expect(() => el.setAttrs(null as never)).not.toThrow();
    expect(() => el.setAttrs(undefined as never)).not.toThrow();
  });

  it('getAttr is the very same function as getAttribute', () => {
    expect(Element.prototype.getAttr).toBe(Element.prototype.getAttribute);
    expect(createEl('p').getAttr('missing')).toBeNull();
  });

  it('matchParent starts at the element itself and stops after lastParent', () => {
    const a = createEl('div', 'a');
    const b = a.createEl('div', 'b');
    const c = b.createEl('span', 'c');
    expect(c.matchParent('.c')).toBe(c);
    expect(c.matchParent('.a')).toBe(a);
    expect(c.matchParent('.a', b)).toBeNull();
    expect(c.matchParent('.b', b)).toBe(b);
    expect(c.matchParent('.nope')).toBeNull();
    expect(() => c.matchParent('!!')).toThrow();
    // The typings example.
    const p = createEl('p');
    const child = p.createEl('strong');
    const grandchild = child.createEl('em');
    expect(p.matchParent('p')).toBe(p);
    expect(p.matchParent('strong')).toBeNull();
    expect(child.matchParent('p')).toBe(p);
    expect(grandchild.matchParent('p', child)).toBeNull();
  });

  it('getCssPropertyValue returns the trimmed computed value', () => {
    const el = document.body.createEl('p');
    el.style.setProperty('--my-var', '  12px ');
    expect(el.getCssPropertyValue('--my-var')).toBe('12px');
    expect(el.getCssPropertyValue('--unset-var')).toBe('');
  });

  it('isActiveElement', () => {
    const input = document.body.createEl('input');
    const other = document.body.createEl('input');
    input.focus();
    expect(input.isActiveElement()).toBe(true);
    expect(other.isActiveElement()).toBe(false);
    // Focus in a window that is not the active one does not count.
    const realActive = window.activeWindow;
    window.activeWindow = {} as Window;
    try {
      expect(input.isActiveElement()).toBe(false);
    } finally {
      window.activeWindow = realActive;
    }
  });

  it('find / findAll / findAllSelf', () => {
    const el = createEl('p', { cls: 'foo' });
    const first = el.createEl('strong', { cls: 'foo' });
    const second = el.createEl('strong', { cls: 'foo' });
    expect(el.find('.foo')).toBe(first);
    expect(el.find('.bar')).toBeNull();
    const all = el.findAll('.foo');
    expect(Array.isArray(all)).toBe(true);
    expect(all).toEqual([first, second]);
    expect(el.findAll('.bar')).toEqual([]);
    expect(el.findAllSelf('.foo')).toEqual([el, first, second]);
    expect(el.findAllSelf('strong')).toEqual([first, second]);
    expect(el.findAllSelf('.bar')).toEqual([]);
  });

  it('SVG elements get the Element helpers too', () => {
    const svg = createSvg('svg');
    svg.addClass('x');
    svg.setAttr('viewBox', '0 0 1 1');
    expect(svg.hasClass('x')).toBe(true);
    expect(svg.getAttr('viewBox')).toBe('0 0 1 1');
    expect(typeof svg.find).toBe('function');
  });
});

describe('HTMLElement.prototype', () => {
  it('hide remembers a non-empty inline display in data-display; show restores it', () => {
    const el = createEl('div');
    el.style.display = 'flex';
    expect(el.hide()).toBeUndefined();
    expect(el.style.display).toBe('none');
    expect(el.getAttribute('data-display')).toBe('flex');
    el.hide(); // second hide keeps the remembered value
    expect(el.getAttribute('data-display')).toBe('flex');
    expect(el.show()).toBeUndefined();
    expect(el.style.display).toBe('flex');
    expect(el.hasAttribute('data-display')).toBe(false);
  });

  it('hide without an inline display leaves no data-display; show clears the inline value', () => {
    const el = createEl('div', { attr: { 'data-display': 'stale' } });
    el.hide();
    expect(el.style.display).toBe('none');
    expect(el.hasAttribute('data-display')).toBe(false);
    el.show();
    expect(el.style.display).toBe('');
  });

  it('show does nothing unless the inline display is none', () => {
    // An element hidden by a stylesheet rule has no inline display and stays hidden.
    const el = createEl('div', { attr: { 'data-display': 'grid' } });
    el.show();
    expect(el.style.display).toBe('');
    expect(el.getAttribute('data-display')).toBe('grid');
    el.style.display = 'block';
    el.show();
    expect(el.style.display).toBe('block');
  });

  it('toggle shows for truthy and hides otherwise, including no argument', () => {
    const el = createEl('div');
    (el.toggle as () => void)();
    expect(el.style.display).toBe('none');
    el.toggle(true);
    expect(el.style.display).toBe('');
    el.toggle(false);
    expect(el.style.display).toBe('none');
  });

  it('toggleVisibility', () => {
    const el = createEl('div');
    (el.toggleVisibility as () => void)();
    expect(el.style.visibility).toBe('hidden');
    el.toggleVisibility(true);
    expect(el.style.visibility).toBe('');
    el.toggleVisibility(false);
    expect(el.style.visibility).toBe('hidden');
  });

  it('isShown is the truthiness of offsetParent', () => {
    const el = document.body.createEl('div');
    // happy-dom has no layout: offsetParent is never set, so the answer is false here.
    expect(el.isShown()).toBe(false);
    Object.defineProperty(el, 'offsetParent', { value: document.body, configurable: true });
    expect(el.isShown()).toBe(true);
    Object.defineProperty(el, 'offsetParent', { value: null, configurable: true });
    expect(el.isShown()).toBe(false);
  });

  it('innerWidth / innerHeight are the scroll size minus the computed padding', () => {
    const el = document.body.createEl('div');
    el.style.padding = '5px 10px';
    // Stand-in for layout: a 100x50 content box with that padding scrolls 120x60.
    Object.defineProperty(el, 'scrollWidth', { value: 120, configurable: true });
    Object.defineProperty(el, 'scrollHeight', { value: 60, configurable: true });
    expect(el.innerWidth).toBe(100);
    expect(el.innerHeight).toBe(50);
    expect(createEl('div').innerWidth).toBe(0);
    const getter = descriptor(HTMLElement.prototype, 'innerWidth');
    expect(typeof getter?.get).toBe('function');
    expect(getter?.set).toBeUndefined();
    expect(getter?.enumerable).toBe(false);
  });

  it('addEventListeners registers every function-valued key', () => {
    const el = createEl('div') as unknown as HTMLElement & { addEventListeners(map: Record<string, unknown>): void };
    const calls: string[] = [];
    el.addEventListeners({ click: () => calls.push('click'), custom: () => calls.push('custom'), skipped: 'nope' });
    el.dispatchEvent(new Event('click'));
    el.dispatchEvent(new Event('custom'));
    el.dispatchEvent(new Event('skipped'));
    expect(calls).toEqual(['click', 'custom']);
  });

  it('uses the documented definition styles', () => {
    for (const name of ['isShown', 'setCssStyles', 'setCssProps', 'addEventListeners']) {
      expect(descriptor(HTMLElement.prototype, name), name).toMatchObject({ enumerable: false, writable: true, configurable: true });
    }
    for (const name of ['matchParent', 'isActiveElement']) {
      expect(descriptor(Element.prototype, name), name).toMatchObject({ enumerable: false, writable: true });
    }
    for (const name of ['show', 'hide', 'toggle', 'toggleVisibility']) {
      expect(descriptor(HTMLElement.prototype, name)?.enumerable, name).toBe(true);
    }
    for (const name of ['addClass', 'setText', 'find']) {
      expect(descriptor(Element.prototype, name)?.enumerable, name).toBe(true);
    }
  });
});

describe('setCssStyles / setCssProps', () => {
  it('setCssStyles assigns style properties and ignores custom properties', () => {
    const el = createEl('p');
    expect(el.setCssStyles({ color: 'red', fontSize: '16px' })).toBeUndefined();
    expect(el.style.color).toBe('red');
    expect(el.style.fontSize).toBe('16px');
    el.setCssStyles({ '--x': '1' } as never);
    expect(el.style.getPropertyValue('--x')).toBe('');
    expect(() => el.setCssStyles(null as never)).not.toThrow();
  });

  it('setCssProps uses setProperty: dashed names and custom properties work, camelCase does not', () => {
    const el = createEl('p');
    expect(el.setCssProps({ color: 'red', 'font-size': '16px', '--x': '1' })).toBeUndefined();
    expect(el.style.color).toBe('red');
    expect(el.style.fontSize).toBe('16px');
    expect(el.style.getPropertyValue('--x')).toBe('1');
    el.setCssProps({ fontSize: '20px' });
    expect(el.style.fontSize).toBe('16px');
    el.setCssProps({ '--x': '' });
    expect(el.style.getPropertyValue('--x')).toBe('');
  });

  it('exist on SVG elements, which get none of the HTMLElement-only helpers', () => {
    const svg = createSvg('svg') as unknown as SVGElement & Record<string, unknown>;
    expect(typeof svg.setCssProps).toBe('function');
    expect(typeof svg.setCssStyles).toBe('function');
    svg.setCssProps({ '--stroke': '2' });
    expect(svg.style.getPropertyValue('--stroke')).toBe('2');
    for (const name of ['show', 'hide', 'toggle', 'toggleVisibility', 'isShown', 'innerWidth', 'innerHeight', 'on', 'off', 'onClickEvent', 'trigger', 'onNodeInserted', 'onWindowMigrated']) {
      expect(svg[name], name).toBeUndefined();
    }
  });
});

describe('Document and DocumentFragment', () => {
  it('documents get on/off and the Node helpers, but no find, class or click helpers', () => {
    const doc = document as unknown as Record<string, unknown>;
    expect(typeof doc.on).toBe('function');
    expect(typeof doc.off).toBe('function');
    expect(typeof doc.createEl).toBe('function');
    for (const name of ['find', 'findAll', 'findAllSelf', 'onClickEvent', 'trigger', 'addClass', 'setText']) {
      expect(doc[name], name).toBeUndefined();
    }
  });

  it('fragments get find and findAll, but not findAllSelf', () => {
    const fragment = createFragment();
    const first = fragment.createEl('strong', { cls: 'foo' });
    const second = fragment.createEl('strong', { cls: 'foo' });
    expect(fragment.find('.foo')).toBe(first);
    expect(fragment.find('.bar')).toBeNull();
    expect(fragment.findAll('.foo')).toEqual([first, second]);
    expect(Array.isArray(fragment.findAll('.bar'))).toBe(true);
    expect((fragment as unknown as Record<string, unknown>).findAllSelf).toBeUndefined();
  });
});
