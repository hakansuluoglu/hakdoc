// The checklist of design/compat/globals-and-dom.md §2-9 as one table: every helper the spec names
// must exist on the documented target with the documented definition style. The behaviour of each
// helper is tested next to its module; the same table also runs in a real browser in
// test/e2e/globals.spec.ts.
import { describe, expect, it } from 'vitest';
import { assign, assignIfAbsent, defineGetter, defineIfFalsy } from './define';

const descriptor = (target: object, name: string): PropertyDescriptor | undefined => Object.getOwnPropertyDescriptor(target, name);
const row = (label: string, target: object, names: string[]): Array<[string, object, string]> => names.map((name) => [`${label}.${name}`, target, name]);

// S1: define-if-falsy, non-enumerable, writable, configurable.
const S1 = [
  ...row('Object', Object, ['isEmpty']),
  ...row('Array.prototype', Array.prototype, ['first', 'last', 'contains', 'remove', 'shuffle', 'unique']),
  ...row('Math', Math, ['clamp', 'square']),
  ...row('String', String, ['isString']),
  ...row('String.prototype', String.prototype, ['contains', 'format']),
  ...row('Number', Number, ['isNumber']),
  ...row('window', window, ['isBoolean']),
  ...row('Element.prototype', Element.prototype, ['matchParent', 'isActiveElement']),
  ...row('HTMLElement.prototype', HTMLElement.prototype, ['isShown', 'setCssStyles', 'setCssProps', 'addEventListeners']),
  ...row('SVGElement.prototype', SVGElement.prototype, ['setCssStyles', 'setCssProps']),
];

// S2: getter only, non-enumerable, configurable.
const S2 = [
  ...row('Node.prototype', Node.prototype, ['doc', 'win']),
  ...row('HTMLElement.prototype', HTMLElement.prototype, ['innerWidth', 'innerHeight']),
  ...row('UIEvent.prototype', UIEvent.prototype, ['targetNode', 'win', 'doc']),
];

// S3 (always assigned) and S4 (assigned when absent): an enumerable, writable data property.
const S3 = [
  ...row('Object', Object, ['each']),
  ...row('Array', Array, ['combine']),
  ...row('Node.prototype', Node.prototype, ['detach', 'empty', 'insertAfter', 'indexOf', 'setChildrenInPlace', 'appendText', 'instanceOf', 'constructorWin', 'createEl', 'createDiv', 'createSpan', 'createSvg']),
  ...row('Element.prototype', Element.prototype, ['getText', 'setText', 'addClass', 'addClasses', 'removeClass', 'removeClasses', 'toggleClass', 'hasClass', 'setAttr', 'setAttrs', 'getAttr', 'getCssPropertyValue', 'find', 'findAll', 'findAllSelf']),
  ...row('HTMLElement.prototype', HTMLElement.prototype, ['show', 'hide', 'toggle', 'toggleVisibility', 'on', 'off', 'onClickEvent', 'trigger', 'onNodeInserted', 'onWindowMigrated']),
  ...row('Document.prototype', Document.prototype, ['on', 'off']),
  ...row('DocumentFragment.prototype', DocumentFragment.prototype, ['find', 'findAll']),
  ...row('UIEvent.prototype', UIEvent.prototype, ['instanceOf']),
  ...row('Event.prototype', Event.prototype, ['constructorWin']),
  ...row('window', window, ['createEl', 'createDiv', 'createSpan', 'createSvg', 'createFragment', 'fish', 'fishAll', 'ajax', 'ajaxPromise', 'ready', 'sleep', 'nextFrame', 'activeWindow', 'activeDocument', 'moment']),
];

describe('the helper checklist (globals-and-dom §2-9)', () => {
  it.each(S1)('%s is defined non-enumerable (S1)', (_label, target, name) => {
    const d = descriptor(target, name);
    expect(typeof d?.value).toBe('function');
    expect([d?.enumerable, d?.writable, d?.configurable]).toEqual([false, true, true]);
  });

  it.each(S2)('%s is a getter without a setter (S2)', (_label, target, name) => {
    const d = descriptor(target, name);
    expect(typeof d?.get).toBe('function');
    expect([d?.set, d?.enumerable, d?.configurable]).toEqual([undefined, false, true]);
  });

  it.each(S3)('%s is a plain enumerable property (S3/S4)', (_label, target, name) => {
    const d = descriptor(target, name);
    expect(d && 'value' in d).toBe(true);
    expect(d?.value).toBeDefined();
    expect([d?.enumerable, d?.writable, d?.configurable]).toEqual([true, true, true]);
  });

  it('bare identifiers resolve for every global function and value', () => {
    // `typeof name` on an undeclared identifier would be 'undefined'.
    expect([typeof createEl, typeof createDiv, typeof createSpan, typeof createSvg, typeof createFragment, typeof fish, typeof fishAll, typeof ajax, typeof ajaxPromise, typeof ready, typeof sleep, typeof nextFrame, typeof isBoolean]).toEqual(Array(13).fill('function'));
    expect([typeof activeWindow, typeof activeDocument]).toEqual(['object', 'object']);
    // `moment` is typed as a UMD global, so TypeScript only allows the bare name inside evaluated code.
    expect((0, eval)('typeof moment')).toBe('function');
  });

  it('shares function objects where the spec says "same function object"', () => {
    expect(Array.prototype.contains).toBe(Array.prototype.includes);
    expect(String.prototype.contains).toBe(String.prototype.includes);
    expect(Element.prototype.getAttr).toBe(Element.prototype.getAttribute);
  });

  it('adds nothing a for...in loop over an array, a string object or a number can see', () => {
    const keys = (value: object): string[] => {
      const seen: string[] = [];
      for (const key in value) seen.push(key);
      return seen;
    };
    expect(keys(['a', 'b'])).toEqual(['0', '1']);
    expect(keys(new String('ab'))).toEqual(['0', '1']);
    expect(keys(new Number(1))).toEqual([]);
  });

  it('keeps the HTMLElement-only helpers off SVG elements, documents and fragments', () => {
    const svg = createSvg('svg') as unknown as Record<string, unknown>;
    for (const name of ['show', 'hide', 'toggle', 'toggleVisibility', 'isShown', 'innerWidth', 'innerHeight', 'on', 'off', 'onClickEvent', 'trigger', 'onNodeInserted', 'onWindowMigrated', 'addEventListeners']) {
      expect(svg[name], `svg.${name}`).toBeUndefined();
    }
    const doc = document as unknown as Record<string, unknown>;
    for (const name of ['find', 'findAll', 'findAllSelf', 'fish', 'onClickEvent', 'trigger', 'addClass', 'hasClass', 'setAttr', 'show', 'hide', 'onNodeInserted', 'getText']) {
      expect(doc[name], `document.${name}`).toBeUndefined();
    }
    const fragment = createFragment() as unknown as Record<string, unknown>;
    for (const name of ['findAllSelf', 'on', 'off', 'addClass', 'setText']) {
      expect(fragment[name], `fragment.${name}`).toBeUndefined();
    }
  });
});

describe('the four definition styles (globals-and-dom §2)', () => {
  const native = (): string => 'native';
  const ours = (): string => 'ours';

  it('S1 lets a truthy member win, replaces a falsy one, and is non-enumerable', () => {
    const target: Record<string, unknown> = { kept: native, falsy: 0 };
    defineIfFalsy(target, 'kept', ours);
    defineIfFalsy(target, 'falsy', ours);
    defineIfFalsy(target, 'fresh', ours);
    expect(target.kept).toBe(native);
    expect(target.falsy).toBe(ours);
    expect(descriptor(target, 'fresh')).toEqual({ value: ours, enumerable: false, writable: true, configurable: true });
    expect(Object.keys(target)).toEqual(['kept']);
  });

  it('S1 also yields to a member inherited from the prototype chain', () => {
    const target = Object.create({ inherited: native }) as Record<string, unknown>;
    defineIfFalsy(target, 'inherited', ours);
    expect(Object.prototype.hasOwnProperty.call(target, 'inherited')).toBe(false);
    expect(target.inherited).toBe(native);
  });

  it('S2 defines a getter whose assignment throws in strict code', () => {
    const target: Record<string, unknown> = {};
    defineGetter(target, 'value', () => 7);
    expect(target.value).toBe(7);
    expect(() => {
      target.value = 8;
    }).toThrow(TypeError);
    expect(Object.keys(target)).toEqual([]);
    expect(descriptor(target, 'value')?.configurable).toBe(true);
  });

  it('S3 always overwrites and is enumerable', () => {
    const target: Record<string, unknown> = { name: native };
    assign(target, 'name', ours);
    expect(descriptor(target, 'name')).toEqual({ value: ours, enumerable: true, writable: true, configurable: true });
  });

  it('S4 assigns only when the name is absent, even if the present value is falsy or inherited', () => {
    const target = Object.create({ inherited: native }) as Record<string, unknown>;
    target.present = native;
    target.falsy = null;
    assignIfAbsent(target, 'present', ours);
    assignIfAbsent(target, 'falsy', ours);
    assignIfAbsent(target, 'inherited', ours);
    assignIfAbsent(target, 'fresh', ours);
    expect([target.present, target.falsy, target.inherited, target.fresh]).toEqual([native, null, native, ours]);
    expect(descriptor(target, 'fresh')).toEqual({ value: ours, enumerable: true, writable: true, configurable: true });
  });
});
