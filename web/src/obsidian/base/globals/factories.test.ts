// Vectors from design/compat/globals-and-dom.md §15 ("Factories") and the 14 steps of §6.1.
import { describe, expect, it, vi } from 'vitest';

describe('createEl', () => {
  it('treats a string as the class list', () => {
    expect(createEl('p', 'a b').outerHTML).toBe('<p class="a b"></p>');
  });

  it('cls: array is joined, an empty array leaves an empty attribute, an empty string nothing', () => {
    expect(createEl('p', { cls: ['a', 'b'] }).outerHTML).toBe('<p class="a b"></p>');
    expect(createEl('p', { cls: [] }).outerHTML).toBe('<p class=""></p>');
    expect(createEl('p', { cls: '' }).outerHTML).toBe('<p></p>');
    expect(createEl('p', '').outerHTML).toBe('<p></p>');
    expect(createEl('p', null as never).outerHTML).toBe('<p></p>');
  });

  it('text is escaped, falsy text is skipped, other values are stringified', () => {
    const p = createEl('p', { text: '<b>x</b>' });
    expect(p.children.length).toBe(0);
    expect(p.textContent).toBe('<b>x</b>');
    expect(createEl('p', { text: 0 as never }).outerHTML).toBe('<p></p>');
    expect(createEl('p', { text: 5 as never }).outerHTML).toBe('<p>5</p>');
    expect(createEl('p', { text: '' }).outerHTML).toBe('<p></p>');
  });

  it('text accepts a fragment or any node and moves it in', () => {
    const fragment = createFragment((f) => f.createEl('strong', { text: 'bar' }));
    expect(createEl('p', { text: fragment }).outerHTML).toBe('<p><strong>bar</strong></p>');
    expect(fragment.childNodes.length).toBe(0);
    const em = createEl('em');
    expect(createEl('p', { text: em as never }).firstChild).toBe(em);
  });

  it('attr: null removes, everything else is stringified', () => {
    const p = createEl('p', { attr: { 'data-a': 1, b: true, c: false, d: null, f: undefined as never } });
    expect(p.getAttribute('data-a')).toBe('1');
    expect(p.getAttribute('b')).toBe('true');
    expect(p.getAttribute('c')).toBe('false');
    expect(p.hasAttribute('d')).toBe(false);
    expect(p.getAttribute('f')).toBe('undefined');
  });

  it('attr runs after cls, so attr.class wins', () => {
    expect(createEl('p', { cls: 'x', attr: { class: 'y' } }).getAttribute('class')).toBe('y');
  });

  it('title is applied whenever it is not undefined', () => {
    expect(createEl('p', { title: '' }).outerHTML).toBe('<p title=""></p>');
    expect(createEl('p', { title: null as never }).getAttribute('title')).toBe('null');
    expect(createEl('p', { title: undefined }).hasAttribute('title')).toBe(false);
    expect(createEl('p', { title: 'tip' }).title).toBe('tip');
  });

  it('value only applies to input, select and option', () => {
    expect(createEl('textarea', { value: 'v' }).value).toBe('');
    expect(createEl('input', { value: 'v' }).value).toBe('v');
    expect(createEl('option', { value: 'v', text: 'l' }).outerHTML).toBe('<option value="v">l</option>');
    expect(createEl('button', { value: 'v' }).hasAttribute('value')).toBe(false);
    expect(createEl('input', { value: '' }).value).toBe('');
  });

  it('type only applies to input and style', () => {
    expect(createEl('button', { type: 'submit' }).hasAttribute('type')).toBe(false);
    expect(createEl('style', { type: 'text/css' }).getAttribute('type')).toBe('text/css');
    expect(createEl('input', { type: 'checkbox' }).type).toBe('checkbox');
  });

  it('placeholder only applies to input, href only to a/link/base', () => {
    expect(createEl('textarea', { placeholder: 'p' }).hasAttribute('placeholder')).toBe(false);
    expect(createEl('input', { placeholder: 'p' }).placeholder).toBe('p');
    expect(createEl('div', { href: 'x' }).hasAttribute('href')).toBe(false);
    expect(createEl('a', { href: 'x' }).getAttribute('href')).toBe('x');
    expect(createEl('link', { href: 'x' }).getAttribute('href')).toBe('x');
    expect(createEl('base', { href: 'x' }).getAttribute('href')).toBe('x');
  });

  it('ignores unknown keys', () => {
    const el = createEl('p', { id: 'x', style: 'color:red', innerHTML: '<b></b>' } as never);
    expect(el.outerHTML).toBe('<p></p>');
  });

  it('calls the callback before attaching, with cls and text already applied', () => {
    const parent = createEl('div');
    let seen: { parent: Node | null; cls: string; text: string | null } | undefined;
    const el = createEl('p', { cls: 'c', text: 't', parent }, (p) => {
      seen = { parent: p.parentNode, cls: p.className, text: p.textContent };
    });
    expect(seen).toEqual({ parent: null, cls: 'c', text: 't' });
    expect(el.parentNode).toBe(parent);
  });

  it('calls the callback even without options', () => {
    const callback = vi.fn();
    const el = createEl('p', undefined, callback);
    expect(callback).toHaveBeenCalledWith(el);
  });

  it('parent appends, prepend inserts first', () => {
    const p = createEl('p');
    p.createSpan('a');
    const b = createEl('b', { parent: p, prepend: true });
    expect(p.firstChild).toBe(b);
    const i = createEl('i', { parent: p });
    expect(p.lastChild).toBe(i);
    expect(p.outerHTML).toBe('<p><b></b><span class="a"></span><i></i></p>');
  });

  it('on* function keys become listeners, with the remainder of the key used verbatim', () => {
    const f = vi.fn();
    const g = vi.fn();
    const el = createEl('button', { onclick: f, onFoo: g, onbar: 'not a function' } as never);
    el.dispatchEvent(new Event('click'));
    expect(f).toHaveBeenCalledTimes(1);
    el.dispatchEvent(new Event('foo'));
    expect(g).not.toHaveBeenCalled();
    el.dispatchEvent(new Event('Foo'));
    expect(g).toHaveBeenCalledTimes(1);
    expect(el.onclick).toBeNull();
    expect(el.hasAttribute('onbar')).toBe(false);
  });

  it('registers the on* listeners after the callback ran', () => {
    // A listener added inside the callback therefore runs before the shorthand one.
    const order: string[] = [];
    const el = createEl('button', { onclick: () => order.push('shorthand') } as never, (button) => {
      button.addEventListener('click', () => order.push('callback'));
    });
    el.dispatchEvent(new Event('click'));
    expect(order).toEqual(['callback', 'shorthand']);
  });

  it('createDiv / createSpan are createEl with the tag fixed', () => {
    expect(createDiv('a').outerHTML).toBe('<div class="a"></div>');
    expect(createSpan({ text: 'x' }).outerHTML).toBe('<span>x</span>');
    const callback = vi.fn();
    const div = createDiv(undefined, callback);
    expect(callback).toHaveBeenCalledWith(div);
  });

  it('is reachable as a window property and as a bare identifier', () => {
    expect(window.createEl).toBe(createEl);
    expect(typeof window.createDiv).toBe('function');
    expect(typeof window.createSpan).toBe('function');
    expect(typeof window.createSvg).toBe('function');
    expect(typeof window.createFragment).toBe('function');
  });
});

describe('node.createEl / createDiv / createSpan / createSvg', () => {
  it('appends to the receiver and overwrites parent on the caller\'s own options object', () => {
    const p = createEl('p');
    const o: DomElementInfo = { cls: 'a' };
    const b = p.createEl('b', o);
    expect(o.parent).toBe(p);
    expect(b.parentNode).toBe(p);
    expect(b.className).toBe('a');
  });

  it('returns a detached element when the receiver is a document', () => {
    const div = document.createDiv({ cls: 'probe' });
    expect(div.className).toBe('probe');
    expect(div.parentNode).toBeNull();
    expect(document.createEl('span').parentNode).toBeNull();
    expect(document.createSvg('svg').parentNode).toBeNull();
  });

  it('ignores an explicit parent', () => {
    const p1 = createEl('p');
    const p2 = createEl('p');
    const b = p1.createEl('b', { parent: p2 });
    expect(b.parentNode).toBe(p1);
    expect(p2.childNodes.length).toBe(0);
  });

  it('accepts a class string, no options, and prepend', () => {
    const p = createEl('p');
    p.createEl('i', 'x');
    p.createDiv();
    p.createSpan({ prepend: true, text: 'first' });
    expect(p.outerHTML).toBe('<p><span>first</span><i class="x"></i><div></div></p>');
  });

  it('works on fragments and runs the callback before attaching', () => {
    const fragment = createFragment();
    let parentInCallback: Node | null | undefined;
    const el = fragment.createEl('p', { text: 'foo' }, (p) => {
      parentInCallback = p.parentNode;
      p.createEl('strong', { text: 'bar' });
    });
    expect(parentInCallback).toBeNull();
    expect(el.parentNode).toBe(fragment);
    expect(el.outerHTML).toBe('<p>foo<strong>bar</strong></p>');
  });

  it('node.createSvg appends an SVG element to the receiver', () => {
    const svg = document.body.createSvg('svg', { cls: 'foo bar' }, (el) => {
      el.createSvg('circle');
    });
    expect(svg.parentNode).toBe(document.body);
    expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(svg.firstElementChild?.localName).toBe('circle');
    svg.detach();
  });
});

describe('createSvg', () => {
  it('creates in the SVG namespace and adds each class of an array', () => {
    const circle = createSvg('circle', { cls: ['a', 'b'] });
    expect(circle.getAttribute('class')).toBe('a b');
    expect(circle.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(circle instanceof SVGElement).toBe(true);
  });

  it('accepts a space-separated class string (deviation: upstream throws)', () => {
    expect(createSvg('svg', 'foo bar').getAttribute('class')).toBe('foo bar');
    expect(createSvg('svg', { cls: 'one' }).getAttribute('class')).toBe('one');
  });

  it('reads only cls, attr, parent and prepend', () => {
    const f = vi.fn();
    const parent = createEl('div');
    parent.createSpan();
    const svg = createSvg('svg', { onclick: f, text: 'ignored', title: 'ignored', attr: { viewBox: '0 0 1 1', gone: null }, parent, prepend: true } as never);
    svg.dispatchEvent(new Event('click'));
    expect(f).not.toHaveBeenCalled();
    expect(svg.textContent).toBe('');
    expect(svg.hasAttribute('title')).toBe(false);
    expect(svg.getAttribute('viewBox')).toBe('0 0 1 1');
    expect(parent.firstChild).toBe(svg);
  });

  it('calls the callback before attaching', () => {
    const parent = createEl('div');
    let parentInCallback: Node | null | undefined;
    createSvg('rect', { parent }, (el) => (parentInCallback = el.parentNode));
    expect(parentInCallback).toBeNull();
    expect(parent.childNodes.length).toBe(1);
  });
});

describe('createFragment, fish, fishAll', () => {
  it('createFragment returns a fragment and passes it to the callback', () => {
    const callback = vi.fn();
    const fragment = createFragment(callback);
    expect(fragment.nodeType).toBe(Node.DOCUMENT_FRAGMENT_NODE);
    expect(callback).toHaveBeenCalledWith(fragment);
    expect(createFragment().childNodes.length).toBe(0);
  });

  it('fish / fishAll search the document', () => {
    const host = document.body.createEl('p');
    host.createEl('strong', { cls: 'fish-target' });
    host.createEl('strong', { cls: 'fish-target' });
    expect(fish('.fish-target')).toBe(host.firstChild);
    expect(fish('.fish-nothing')).toBeNull();
    const all = fishAll('.fish-target');
    expect(Array.isArray(all)).toBe(true);
    expect(all).toHaveLength(2);
    expect(fishAll('.fish-nothing')).toEqual([]);
    host.detach();
  });
});
