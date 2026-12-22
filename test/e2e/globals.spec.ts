// Real-browser run of the base runtime: the recorded vectors of design/compat/globals-and-dom.md
// §15, the definition styles of §2, and the parts the happy-dom unit tests cannot see at all
// (layout, DOMTokenList validation, `animationstart`, a second realm, real input events, the live
// phone/tablet profile).
//
// The app does not install the globals yet, so this spec bundles the modules itself and loads them
// into an empty page on a made-up origin; it needs nothing from the HakDoc server.
import { expect, test, type Page } from '@playwright/test';
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://base-runtime.test';

/* eslint-disable @typescript-eslint/no-explicit-any */
// Names that only exist inside the page once the bundle ran.
declare const HakDocBase: any, check: any;
declare const createEl: any, createDiv: any, createSpan: any, createSvg: any, createFragment: any;
declare const fish: any, fishAll: any, ajax: any, ajaxPromise: any, ready: any, sleep: any, nextFrame: any;
declare const isBoolean: any, activeWindow: any, activeDocument: any, moment: any;

let bundle: { js: string; css: string };

test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: [
        "export { installGlobals } from './web/src/obsidian/base/globals/index';",
        "export { Platform, applyPlatformBodyClasses } from './web/src/obsidian/base/platform';",
        "export { Keymap, Scope } from './web/src/obsidian/base/keymap';",
        "export { moment } from './web/src/obsidian/base/moment';",
      ].join('\n'),
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'HakDocBase',
    target: 'es2022',
    outdir: 'out',
    logLevel: 'silent',
  });
  const text = (ext: string): string => result.outputFiles.find((file) => file.path.endsWith(ext))?.text ?? '';
  bundle = { js: text('.js'), css: text('.css') };
  expect(bundle.css).toContain('node-inserted');
});

// Tiny assertion collector that runs inside the page; a test reads the failures back and expects none.
const HARNESS = `
window.check = (() => {
  const failures = [];
  const show = (v) => { try { return typeof v === 'function' ? 'function' : v === undefined ? 'undefined' : JSON.stringify(v); } catch { return String(v); } };
  const same = (a, b) => Object.is(a, b) || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i])));
  return {
    is(name, fn, ...rest) {
      const want = rest.length ? rest[0] : true;
      try {
        const got = fn();
        if (!same(got, want)) failures.push(name + ': got ' + show(got) + ', want ' + show(want));
      } catch (error) {
        failures.push(name + ': threw ' + error);
      }
    },
    throws(name, fn, errorName) {
      try {
        fn();
        failures.push(name + ': did not throw');
      } catch (error) {
        if (error.name !== errorName) failures.push(name + ': threw ' + error.name + ', want ' + errorName);
      }
    },
    done() { return failures.splice(0); },
  };
})();`;

const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/base.css"></head><body><script src="/base.js"></script><script src="/harness.js"></script></body></html>`;
const EMPTY = '<!doctype html><html><head></head><body></body></html>';

/** Opens the empty page with the bundle loaded; `install: false` leaves the globals uninstalled. */
async function open(page: Page, { install = true }: { install?: boolean } = {}): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    switch (new URL(request.url()).pathname) {
      case '/':
        return route.fulfill({ contentType: 'text/html', body: PAGE });
      case '/frame.html':
        return route.fulfill({ contentType: 'text/html', body: EMPTY });
      case '/base.js':
        return route.fulfill({ contentType: 'text/javascript', body: bundle.js });
      case '/base.css':
        return route.fulfill({ contentType: 'text/css', body: bundle.css });
      case '/harness.js':
        return route.fulfill({ contentType: 'text/javascript', body: HARNESS });
      case '/json':
        return route.fulfill({ contentType: 'application/json', body: '{"a":1}' });
      case '/echo':
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ headers: request.headers(), body: request.postData() }) });
      case '/missing':
        return route.fulfill({ status: 404, contentType: 'text/plain', body: 'nope' });
      case '/unreachable':
        return route.abort();
      default:
        return route.fulfill({ status: 404, body: '' });
    }
  });
  await page.goto(`${ORIGIN}/`);
  if (install) await page.evaluate(() => HakDocBase.installGlobals(window));
  return errors;
}

test.describe('definition styles (§2)', () => {
  test('every helper exists on the main realm with its documented descriptor', async ({ page }) => {
    const errors = await open(page);
    const failures = await page.evaluate(() => {
      const { is, done } = check;
      const w = window as any;
      const descriptor = (target: object, key: string) => Object.getOwnPropertyDescriptor(target, key);
      const s1 = (target: object, key: string) => {
        const d = descriptor(target, key);
        return !!d && typeof d.value === 'function' && d.enumerable === false && d.writable === true && d.configurable === true;
      };
      const s2 = (target: object, key: string) => {
        const d = descriptor(target, key);
        return !!d && typeof d.get === 'function' && d.set === undefined && d.enumerable === false && d.configurable === true;
      };
      const s3 = (target: object, key: string) => {
        const d = descriptor(target, key);
        return !!d && 'value' in d && d.enumerable === true && d.writable === true && d.configurable === true;
      };

      const S1: Array<[string, object, string[]]> = [
        ['Object', Object, ['isEmpty']],
        ['Array.prototype', Array.prototype, ['first', 'last', 'contains', 'remove', 'shuffle', 'unique']],
        ['Math', Math, ['clamp', 'square']],
        ['String', String, ['isString']],
        ['String.prototype', String.prototype, ['contains', 'format']],
        ['Number', Number, ['isNumber']],
        ['window', window, ['isBoolean']],
        ['Element.prototype', Element.prototype, ['matchParent', 'isActiveElement']],
        ['HTMLElement.prototype', HTMLElement.prototype, ['isShown', 'setCssStyles', 'setCssProps', 'addEventListeners']],
        ['SVGElement.prototype', SVGElement.prototype, ['setCssStyles', 'setCssProps']],
      ];
      for (const [label, target, keys] of S1) for (const key of keys) is(`S1 ${label}.${key}`, () => s1(target, key));

      const S2: Array<[string, object, string[]]> = [
        ['Node.prototype', Node.prototype, ['doc', 'win']],
        ['HTMLElement.prototype', HTMLElement.prototype, ['innerWidth', 'innerHeight']],
        ['UIEvent.prototype', UIEvent.prototype, ['targetNode', 'win', 'doc']],
      ];
      for (const [label, target, keys] of S2) for (const key of keys) is(`S2 ${label}.${key}`, () => s2(target, key));

      // S3 and S4 look the same once installed: an enumerable, writable data property.
      const S3: Array<[string, object, string[]]> = [
        ['Object', Object, ['each']],
        ['Array', Array, ['combine']],
        ['Node.prototype', Node.prototype, ['detach', 'empty', 'insertAfter', 'indexOf', 'setChildrenInPlace', 'appendText', 'instanceOf', 'constructorWin', 'createEl', 'createDiv', 'createSpan', 'createSvg']],
        ['Element.prototype', Element.prototype, ['getText', 'setText', 'addClass', 'addClasses', 'removeClass', 'removeClasses', 'toggleClass', 'hasClass', 'setAttr', 'setAttrs', 'getAttr', 'getCssPropertyValue', 'find', 'findAll', 'findAllSelf']],
        ['HTMLElement.prototype', HTMLElement.prototype, ['show', 'hide', 'toggle', 'toggleVisibility', 'on', 'off', 'onClickEvent', 'trigger', 'onNodeInserted', 'onWindowMigrated']],
        ['Document.prototype', Document.prototype, ['on', 'off']],
        ['DocumentFragment.prototype', DocumentFragment.prototype, ['find', 'findAll']],
        ['UIEvent.prototype', UIEvent.prototype, ['instanceOf']],
        ['Event.prototype', Event.prototype, ['constructorWin']],
        ['window', window, ['createEl', 'createDiv', 'createSpan', 'createSvg', 'createFragment', 'fish', 'fishAll', 'ajax', 'ajaxPromise', 'ready', 'sleep', 'nextFrame', 'activeWindow', 'activeDocument', 'moment']],
      ];
      for (const [label, target, keys] of S3) for (const key of keys) is(`S3 ${label}.${key}`, () => s3(target, key));

      // Same function objects, not wrappers.
      is('Array contains === includes', () => Array.prototype.contains === Array.prototype.includes);
      is('String contains === includes', () => (String.prototype as any).contains === String.prototype.includes);
      is('getAttr === getAttribute', () => (Element.prototype as any).getAttr === Element.prototype.getAttribute);
      is('document.on is the prototype method', () => (document as any).on === (Document.prototype as any).on);

      // Natives are left alone.
      for (const [label, value] of [['Element.prepend', Element.prototype.prepend], ['Object.hasOwn', Object.hasOwn], ['findLastIndex', Array.prototype.findLastIndex], ['matchMedia', window.matchMedia], ['ResizeObserver', window.ResizeObserver], ['startsWith', String.prototype.startsWith]] as Array<[string, unknown]>) {
        is(`native ${label} untouched`, () => /\[native code\]/.test(String(value)));
      }

      // Where the helpers must NOT be.
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as any;
      for (const key of ['show', 'hide', 'toggle', 'toggleVisibility', 'isShown', 'innerWidth', 'innerHeight', 'on', 'off', 'onClickEvent', 'trigger', 'onNodeInserted', 'onWindowMigrated', 'addEventListeners']) is(`svg.${key}`, () => svg[key], undefined);
      for (const key of ['addClass', 'setAttr', 'find', 'setCssProps', 'setCssStyles', 'createEl', 'detach']) is(`svg.${key} exists`, () => typeof svg[key], 'function');
      for (const key of ['find', 'findAll', 'findAllSelf', 'fish', 'onClickEvent', 'trigger', 'addClass', 'hasClass', 'setAttr', 'show', 'hide', 'onNodeInserted', 'getText']) is(`document.${key}`, () => (document as any)[key], undefined);
      for (const key of ['on', 'off', 'createEl', 'createDiv', 'detach', 'empty', 'instanceOf']) is(`document.${key} exists`, () => typeof (document as any)[key], 'function');
      const fragment = document.createDocumentFragment() as any;
      for (const key of ['findAllSelf', 'on', 'off', 'addClass', 'setText']) is(`fragment.${key}`, () => fragment[key], undefined);
      for (const key of ['find', 'findAll', 'createEl', 'appendText']) is(`fragment.${key} exists`, () => typeof fragment[key], 'function');
      is('text nodes inherit the Node helpers', () => typeof (document.createTextNode('x') as any).detach, 'function');
      // `window` is not a Node.
      for (const key of ['doc', 'win', 'on', 'off', 'detach', 'constructorWin']) is(`window.${key}`, () => w[key], undefined);
      // Owned by other modules or forbidden on this host.
      for (const key of ['app', 'Notice', 'request', 'requestUrl', 'DOMPurify', 'CodeMirror', 'Prism', 'require', 'module', 'electron', 'Capacitor', 'process', 'Buffer', 'global']) is(`window.${key}`, () => w[key], undefined);
      // The event extensions stop at UIEvent.
      is('plain events have no getters', () => [(new Event('x') as any).win, (new Event('x') as any).doc, (new CustomEvent('x') as any).targetNode, (new Event('x') as any).instanceOf, (new AnimationEvent('x') as any).win, (new ClipboardEvent('copy') as any).targetNode], [undefined, undefined, undefined, undefined, undefined, undefined]);
      is('UI events have them', () => [new KeyboardEvent('keydown'), new FocusEvent('focus'), new InputEvent('input'), new WheelEvent('wheel'), new PointerEvent('pointerdown'), new MouseEvent('click')].every((event: any) => event.win === window && event.doc === document));
      is('every event carries constructorWin', () => (new Event('x') as any).constructorWin === window && (new MouseEvent('x') as any).constructorWin === window);
      is('Touch.touchType is not polyfilled', () => !('Touch' in window) || Object.getOwnPropertyDescriptor((window as any).Touch.prototype, 'touchType') === undefined);
      return done();
    });
    expect(failures).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('S1/S4 leave an existing member alone, S3 overwrites, S2 replaces (fresh realm)', async ({ page }) => {
    await open(page, { install: false });
    const failures = await page.evaluate(async () => {
      const { is, done } = check;
      const frame = document.createElement('iframe');
      frame.src = '/frame.html';
      document.body.appendChild(frame);
      await new Promise((resolve) => frame.addEventListener('load', resolve));
      const fw = frame.contentWindow as any;
      const mine = (): string => 'already there';

      // S1: a truthy member wins, a falsy one is replaced (and becomes non-enumerable).
      fw.Array.prototype.first = mine;
      fw.Math.clamp = mine;
      fw.isBoolean = mine;
      fw.Object.isEmpty = mine;
      fw.String.prototype.format = mine;
      fw.Number.isNumber = mine;
      fw.Element.prototype.matchParent = mine;
      fw.HTMLElement.prototype.isShown = mine;
      fw.SVGElement.prototype.setCssProps = mine;
      fw.Array.prototype.last = 0;
      fw.Math.square = null;
      // S4: only assigned when absent.
      fw.HTMLElement.prototype.show = mine;
      fw.HTMLElement.prototype.toggleVisibility = mine;
      fw.Object.each = mine;
      fw.Array.combine = mine;
      // S3: always overwritten.
      fw.Node.prototype.detach = mine;
      fw.Element.prototype.addClass = mine;
      fw.HTMLElement.prototype.on = mine;
      fw.createEl = mine;
      fw.sleep = mine;
      fw.activeWindow = 'stale';
      // S2: the getter is defined whatever was there.
      Object.defineProperty(fw.Node.prototype, 'doc', { value: 'stale', writable: true, configurable: true });

      HakDocBase.installGlobals(fw);

      is('S1 kept', () => [fw.Array.prototype.first, fw.Math.clamp, fw.isBoolean, fw.Object.isEmpty, fw.String.prototype.format, fw.Number.isNumber, fw.Element.prototype.matchParent, fw.HTMLElement.prototype.isShown, fw.SVGElement.prototype.setCssProps].every((value) => value === mine));
      is('S1 on HTMLElement is independent of SVGElement', () => typeof fw.HTMLElement.prototype.setCssProps === 'function' && fw.HTMLElement.prototype.setCssProps !== mine);
      is('S1 replaces a falsy member', () => [typeof fw.Array.prototype.last, typeof fw.Math.square, Object.getOwnPropertyDescriptor(fw.Array.prototype, 'last')!.enumerable], ['function', 'function', false]);
      is('S4 kept', () => [fw.HTMLElement.prototype.show, fw.HTMLElement.prototype.toggleVisibility, fw.Object.each, fw.Array.combine].every((value) => value === mine));
      is('S4 defined where absent', () => typeof fw.HTMLElement.prototype.hide === 'function' && typeof fw.HTMLElement.prototype.toggle === 'function');
      is('S3 overwritten', () => [fw.Node.prototype.detach, fw.Element.prototype.addClass, fw.HTMLElement.prototype.on, fw.createEl, fw.sleep].every((value) => typeof value === 'function' && value !== mine));
      is('S3 activeWindow reset on first install', () => fw.activeWindow === fw);
      is('S2 getter installed', () => typeof Object.getOwnPropertyDescriptor(fw.Node.prototype, 'doc')!.get, 'function');
      // The main realm was never installed and must still be clean.
      is('main realm untouched', () => [(window as any).createEl, (Array.prototype as any).first, (document.body as any).addClass], [undefined, undefined, undefined]);
      return done();
    });
    expect(failures).toEqual([]);
  });

  test('getter-only members reject assignment in strict code', async ({ page }) => {
    await open(page);
    const failures = await page.evaluate(() => {
      'use strict';
      const { throws, done } = check;
      throws('el.doc =', () => { createEl('div').doc = null; }, 'TypeError');
      throws('el.win =', () => { createEl('div').win = null; }, 'TypeError');
      throws('el.innerWidth =', () => { createEl('div').innerWidth = 5; }, 'TypeError');
      throws('event.targetNode =', () => { (new MouseEvent('click') as any).targetNode = null; }, 'TypeError');
      return done();
    });
    expect(failures).toEqual([]);
  });
});

test.describe('recorded vectors (§15)', () => {
  test('language level', async ({ page }) => {
    await open(page);
    const failures = await page.evaluate(() => {
      const { is, done } = check;
      const O = Object as any, A = Array as any, M = Math as any, S = String as any, N = Number as any;
      is('isEmpty(null)', () => O.isEmpty(null));
      is('isEmpty(undefined)', () => O.isEmpty(undefined));
      is('isEmpty([1])', () => O.isEmpty([1]), false);
      is('isEmpty([])', () => O.isEmpty([]));
      is("isEmpty('')", () => O.isEmpty(''));
      is("isEmpty('a')", () => O.isEmpty('a'), false);
      is('isEmpty(inherited only)', () => O.isEmpty(Object.create({ a: 1 })));
      is('each stops on false after a, b', () => {
        const seen: string[] = [];
        const result = O.each({ a: 1, b: 2, c: 3 }, (_value: number, key: string) => { seen.push(key); return key === 'b' ? false : undefined; });
        return [result, seen.join()];
      }, [false, 'a,b']);
      is('each does not stop on 0', () => O.each({ a: 1 }, () => 0));
      is('each(null)', () => O.each(null, () => false));
      is('each passes (value, key) with the context', () => {
        const context = {};
        let ok = false;
        O.each({ a: 1 }, function (this: unknown, value: number, key: string) { ok = this === context && value === 1 && key === 'a'; }, context);
        return ok;
      });
      is('combine', () => A.combine([[1, 2], [], [3]]), [1, 2, 3]);
      is('combine([])', () => A.combine([]), []);
      is('[].first()', () => ([] as any).first(), undefined);
      is('[1,2,3].last()', () => ([1, 2, 3] as any).last(), 3);
      is('[].last()', () => ([] as any).last(), undefined);
      is('[NaN].contains(NaN)', () => ([NaN] as any).contains(NaN));
      is('remove', () => { const a: any = [1, 2, 1, 3]; const result = a.remove(1); return [result, a.join()]; }, [undefined, '2,3']);
      is('remove never removes NaN', () => { const a: any = [NaN]; a.remove(NaN); return a.length; }, 1);
      is('shuffle returns the same array', () => { const a: any = [1, 2, 3]; return a.shuffle() === a && a.length === 3; });
      is('unique', () => { const a: any = [3, 1, 3, 2, 1]; const u = a.unique(); return [u.join(), u !== a, a.length]; }, ['3,1,2', true, 5]);
      is('unique uses Set semantics', () => ([NaN, NaN, 0, -0] as any).unique().length, 2);
      is('for...in over an array', () => { const keys: string[] = []; for (const key in [1]) keys.push(key); return keys.join(); }, '0');
      is('clamp(5,0,3)', () => M.clamp(5, 0, 3), 3);
      is('clamp(5,3,0)', () => M.clamp(5, 3, 0), 0);
      is('clamp(-5,3,0)', () => M.clamp(-5, 3, 0), 0);
      is('clamp(NaN)', () => M.clamp(NaN, 0, 1), NaN);
      is('square', () => M.square(-3), 9);
      is("'{0} {2} {0}'.format('a')", () => ('{0} {2} {0}' as any).format('a'), 'a {2} a');
      is("'{0}'.format(null)", () => ('{0}' as any).format(null), 'null');
      is("'{0}'.format()", () => ('{0}' as any).format(), '{0}');
      is("'{0}'.format(0)", () => ('{0}' as any).format(0), '0');
      is('{00}, {x}, {-1} are never replaced', () => ('{00}{x}{-1}' as any).format('a'), '{00}{x}{-1}');
      is('format joins an array argument', () => ('{0}' as any).format([1, 2]), '1,2');
      is('format {10}', () => ('{10}' as any).format(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 'ten'), 'ten');
      is('isNumber(NaN)', () => N.isNumber(NaN));
      is("isNumber('1')", () => N.isNumber('1'), false);
      is('isNumber(new Number(1))', () => N.isNumber(new Number(1)), false);
      is("isString(new String('a'))", () => S.isString(new String('a')));
      is('isString(1)', () => S.isString(1), false);
      is('isBoolean', () => [isBoolean(false), isBoolean(new Boolean(true)), isBoolean(0)], [true, false, false]);
      is('URL.parse returns null instead of throwing', () => [(URL as any).parse('::'), (URL as any).canParse('https://a.test/')], [null, true]);
      return done();
    });
    expect(failures).toEqual([]);
  });

  test('factories', async ({ page }) => {
    await open(page);
    const failures = await page.evaluate(() => {
      const { is, done } = check;
      is("createEl('p','a b')", () => createEl('p', 'a b').outerHTML, '<p class="a b"></p>');
      is('cls: []', () => createEl('p', { cls: [] }).outerHTML, '<p class=""></p>');
      is("cls: ''", () => createEl('p', { cls: '' }).outerHTML, '<p></p>');
      is('cls: array', () => createEl('p', { cls: ['a', 'b'] }).outerHTML, '<p class="a b"></p>');
      is('null options', () => createEl('p', null).outerHTML, '<p></p>');
      is("'' options", () => createEl('p', '').outerHTML, '<p></p>');
      is('text is escaped', () => createEl('p', { text: '<b>x</b>' }).innerHTML, '&lt;b&gt;x&lt;/b&gt;');
      is('text: 0', () => createEl('p', { text: 0 }).outerHTML, '<p></p>');
      is('text: 5', () => createEl('p', { text: 5 }).outerHTML, '<p>5</p>');
      is('text: Node', () => createEl('p', { text: document.createElement('b') }).outerHTML, '<p><b></b></p>');
      is('attr', () => createEl('p', { attr: { 'data-a': 1, b: true, c: false, d: null, f: undefined } }).outerHTML, '<p data-a="1" b="true" c="false" f="undefined"></p>');
      is('attr.class overrides cls', () => createEl('p', { cls: 'x', attr: { class: 'y' } }).outerHTML, '<p class="y"></p>');
      is("title: ''", () => createEl('p', { title: '' }).outerHTML, '<p title=""></p>');
      is('title: null', () => createEl('p', { title: null }).outerHTML, '<p title="null"></p>');
      is('textarea value', () => createEl('textarea', { value: 'v' }).value, '');
      is('button value', () => createEl('button', { value: 'v' }).value, '');
      is('input value', () => createEl('input', { value: 'v' }).value, 'v');
      is('option', () => createEl('option', { value: 'v', text: 'l' }).outerHTML, '<option value="v">l</option>');
      is('button type', () => createEl('button', { type: 'submit' }).hasAttribute('type'), false);
      is('style type', () => createEl('style', { type: 'text/css' }).getAttribute('type'), 'text/css');
      is('input type', () => createEl('input', { type: 'checkbox' }).type, 'checkbox');
      is('value is assigned before type', () => createEl('input', { type: 'checkbox', value: 'v' }).outerHTML, '<input type="checkbox" value="v">');
      is('textarea placeholder', () => createEl('textarea', { placeholder: 'p' }).hasAttribute('placeholder'), false);
      is('input placeholder', () => createEl('input', { placeholder: 'p' }).placeholder, 'p');
      is('div href', () => createEl('div', { href: 'x' }).hasAttribute('href'), false);
      is('a / link / base href', () => ['a', 'link', 'base'].map((tag) => createEl(tag, { href: 'x' }).getAttribute('href')).join(), 'x,x,x');
      is('unknown keys are ignored', () => createEl('p', { id: 'i', style: 'color:red', innerHTML: '<b>' }).outerHTML, '<p></p>');
      is('callback runs before attach, after cls/text, before the on* listeners', () => {
        const parent = createEl('div');
        let seen: unknown[] = [];
        let clicks = 0;
        createEl('b', { cls: 'c', text: 't', parent, onclick: () => clicks++ }, (el: HTMLElement) => {
          el.dispatchEvent(new Event('click'));
          seen = [el.parentNode, el.className, el.textContent, clicks];
        });
        return seen;
      }, [null, 'c', 't', 0]);
      is('prepend', () => { const p = createEl('p'); p.createSpan('a'); createEl('b', { parent: p, prepend: true }); return p.innerHTML; }, '<b></b><span class="a"></span>');
      is('on* keys', () => {
        const calls: string[] = [];
        const el = createEl('button', { onclick: () => calls.push('f'), onFoo: () => calls.push('g'), onbar: 'alert(1)' });
        el.dispatchEvent(new Event('click'));
        el.dispatchEvent(new Event('Foo'));
        el.dispatchEvent(new Event('foo'));
        return [calls.join(), el.onclick, el.hasAttribute('onbar')];
      }, ['f,g', null, false]);
      is('node.createEl writes parent onto the caller\'s options', () => { const p = createEl('p'); const o: any = { cls: 'a' }; p.createEl('b', o); return o.parent === p; });
      is('node.createEl ignores an explicit parent', () => { const p1 = createEl('p'); const p2 = createEl('p'); const b = p1.createEl('b', { parent: p2 }); return b.parentNode === p1 && p2.childNodes.length === 0; });
      is('createSvg class array', () => { const c = createSvg('circle', { cls: ['a', 'b'] }); return [c.getAttribute('class'), c.namespaceURI]; }, ['a b', 'http://www.w3.org/2000/svg']);
      is('createSvg ignores text, title and on* keys', () => { let n = 0; const s = createSvg('svg', { onclick: () => n++, text: 'x', title: 't' }); s.dispatchEvent(new Event('click')); return [n, s.outerHTML]; }, [0, '<svg></svg>']);
      is('createSvg splits a class string (documented deviation)', () => createSvg('g', 'a b').getAttribute('class'), 'a b');
      is('createFragment', () => { let seen: unknown; const f = createFragment((x: unknown) => { seen = x; }); return f === seen && f.nodeType === 11; });
      is('createDiv / createSpan', () => [createDiv('x').outerHTML, createSpan({ text: 'y' }).outerHTML], ['<div class="x"></div>', '<span>y</span>']);
      is('fish / fishAll', () => fish('body') === document.body && Array.isArray(fishAll('body')) && fishAll('body')[0] === document.body);
      return done();
    });
    expect(failures).toEqual([]);
  });

  test('Node and Element helpers, including the ones that need layout', async ({ page }) => {
    await open(page);
    const failures = await page.evaluate(() => {
      const { is, throws, done } = check;
      const names = (node: Node): string => Array.from(node.childNodes).map((child) => (child as Element).localName).join('');
      is('insertAfter(n, null | undefined) prepends and returns n', () => {
        const p = createEl('div'); const a = p.createSpan(); const n = createEl('b'); const m = createEl('i');
        const result = p.insertAfter(n, null); p.insertAfter(m, undefined);
        return [result === n, p.firstChild === m, p.childNodes[1] === n, p.lastChild === a];
      }, [true, true, true, true]);
      throws('insertAfter after a stranger that has a next sibling', () => { const p = createEl('div'); const q = createEl('div'); const a = q.createSpan(); q.createSpan(); p.insertAfter(createEl('b'), a); }, 'NotFoundError');
      is('insertAfter after a stranger without a next sibling appends', () => { const p = createEl('div'); p.createSpan(); const a = createEl('div').createSpan(); const n = createEl('b'); p.insertAfter(n, a); return p.lastChild === n; });
      is('indexOf', () => { const p = createEl('div'); p.appendText('x'); const a = p.createSpan(); return [p.indexOf(a), p.indexOf(null), p.indexOf(createEl('b'))]; }, [1, -1, -1]);
      is('setChildrenInPlace([c,a,d]) on [a,b,c]', () => { const p = createEl('div'); const a = p.createEl('a'); const b = p.createEl('b'); const c = p.createEl('c'); p.setChildrenInPlace([c, a, createEl('d')]); return [names(p), b.parentNode]; }, ['cad', null]);
      is('setChildrenInPlace([a,c]) on [a,b,c] is one removal, no insertion', () => {
        const p = createEl('div'); const a = p.createEl('a'); p.createEl('b'); const c = p.createEl('c');
        const observer = new MutationObserver(() => {}); observer.observe(p, { childList: true });
        p.setChildrenInPlace([a, c]);
        const records = observer.takeRecords(); observer.disconnect();
        return [records.reduce((n, r) => n + r.removedNodes.length, 0), records.reduce((n, r) => n + r.addedNodes.length, 0), names(p)];
      }, [1, 0, 'ac']);
      is('setChildrenInPlace([])', () => { const p = createEl('div'); p.createEl('a'); p.appendText('x'); p.setChildrenInPlace([]); return p.childNodes.length; }, 0);
      is('appendText(null)', () => { const d = createEl('div'); const result = d.appendText(null); return [d.textContent, result]; }, ['null', undefined]);
      is('setText(fragment)', () => { const el = createEl('div', { text: 'old' }); const f = createFragment(); f.createSpan(); f.createSpan(); el.setText(f); return [el.innerHTML, f.childNodes.length]; }, ['<span></span><span></span>', 0]);
      is('setText(null)', () => { const el = createEl('div'); const result = el.setText(null); return [el.textContent, result]; }, ['null', undefined]);
      is('setText(undefined)', () => { const el = createEl('div'); el.setText(undefined); return el.textContent; }, 'undefined');
      is('setText never parses HTML', () => { const el = createEl('div'); el.setText('<b>'); return el.innerHTML; }, '&lt;b&gt;');

      // DOMTokenList validation: happy-dom accepts these tokens, a browser throws.
      throws("addClass('a b')", () => createEl('div').addClass('a b'), 'InvalidCharacterError');
      throws("addClass('')", () => createEl('div').addClass(''), 'SyntaxError');
      is('tokens before the bad one stay added', () => { const el = createEl('div'); try { el.addClass('x', 'a b', 'y'); } catch { /* expected */ } return el.className; }, 'x');
      is("addClass(['a','b']) adds the class a,b", () => { const el = createEl('div'); el.addClass(['a', 'b']); return el.className; }, 'a,b');
      is('addClass() is a no-op', () => { const el = createEl('div'); return [el.addClass(), el.hasAttribute('class')]; }, [undefined, false]);
      is('addClasses(null)', () => { const el = createEl('div'); el.addClasses(null); el.addClasses(undefined); return el.hasAttribute('class'); }, false);
      throws('removeClasses(null)', () => createEl('div').removeClasses(null), 'TypeError');
      is("toggleClass('a') removes", () => { const el = createEl('div', 'a'); const result = el.toggleClass('a'); return [el.className, result]; }, ['', undefined]);
      is("toggleClass('a') never adds", () => { const el = createEl('div'); el.toggleClass('a'); return el.className; }, '');
      is('toggleClass with a truthy value adds', () => { const el = createEl('div'); el.toggleClass('a', 1); el.toggleClass(['x', 'y'], true); return el.className; }, 'a x y');
      is('hasClass', () => { const el = createEl('div', 'a b'); return [el.hasClass('a'), el.hasClass('a b')]; }, [true, false]);
      is('setAttr', () => { const el = createEl('div'); el.setAttr('e', undefined); el.setAttr('d', 'x'); const result = el.setAttr('d', null); el.setAttr('c', false); return [el.outerHTML, result]; }, ['<div e="undefined" c="false"></div>', undefined]);
      is('setAttrs(null)', () => { const el = createEl('div'); el.setAttrs(null); el.setAttrs(undefined); return el.outerHTML; }, '<div></div>');
      is('matchParent', () => {
        const a = createEl('div', 'a'); const b = a.createDiv('b'); const c = b.createDiv('c');
        return [c.matchParent('.a', b), c.matchParent('.b', b) === b, c.matchParent('.c') === c, c.matchParent('.a') === a, c.matchParent('.none')];
      }, [null, true, true, true, null]);
      throws('matchParent with an invalid selector', () => createEl('div').matchParent('!!'), 'SyntaxError');
      is('findAllSelf', () => { const el = createEl('div', 'm'); const child = el.createDiv('m'); const all = el.findAllSelf('.m'); return [all.length, all[0] === el, all[1] === child, Array.isArray(el.findAll('.m')), el.find('.m') === child]; }, [2, true, true, true, true]);

      is('hide / show with an inline display', () => {
        const el = createEl('div'); el.style.display = 'flex';
        el.hide(); const hidden = [el.style.display, el.getAttribute('data-display')].join();
        el.hide(); const again = el.getAttribute('data-display');
        el.show();
        return [hidden, again, el.style.display, el.hasAttribute('data-display')];
      }, ['none,flex', 'flex', 'flex', false]);
      is('hide without an inline display drops a stale data-display', () => { const el = createEl('div'); el.setAttribute('data-display', 'stale'); el.hide(); return [el.style.display, el.hasAttribute('data-display')]; }, ['none', false]);
      is('show() leaves a stylesheet-hidden element hidden', () => {
        const style = document.head.createEl('style', { text: '.sheet-hidden{display:none}' });
        const el = document.body.createDiv('sheet-hidden');
        el.show();
        const display = getComputedStyle(el).display;
        el.remove(); style.remove();
        return [display, el.hasAttribute('style')];
      }, ['none', false]);
      is('toggle() hides', () => { const el = createEl('div'); el.toggle(); const hidden = el.style.display; el.toggle(true); return [hidden, el.style.display]; }, ['none', '']);
      is('toggleVisibility() hides', () => { const el = createEl('div'); el.toggleVisibility(); const hidden = el.style.visibility; el.toggleVisibility(true); return [hidden, el.style.visibility]; }, ['hidden', '']);

      // Layout.
      is('innerWidth / innerHeight of a 100x50 content box with padding 5px 10px', () => {
        const el = document.body.createDiv(); el.style.cssText = 'width:100px;height:50px;padding:5px 10px;box-sizing:content-box';
        const size = [el.innerWidth, el.innerHeight]; el.remove(); return size;
      }, [100, 50]);
      is('innerWidth counts overflow (scroll size)', () => {
        const el = document.body.createDiv(); el.style.cssText = 'width:100px;height:50px;padding:5px 10px;overflow:hidden';
        el.createDiv().style.cssText = 'width:300px;height:10px';
        const width = el.innerWidth; el.remove(); return width > 100;
      });
      is('innerWidth of a detached element', () => createEl('div').innerWidth, 0);
      is('isShown', () => {
        const el = document.body.createDiv(); el.textContent = 'x';
        const attached = el.isShown();
        el.style.visibility = 'hidden'; const invisible = el.isShown(); el.style.visibility = '';
        el.style.display = 'none'; const none = el.isShown(); el.style.display = '';
        const child = el.createDiv(); el.style.display = 'none'; const insideNone = child.isShown(); el.style.display = '';
        el.style.position = 'fixed'; const fixed = el.isShown(); el.style.position = '';
        const transformed = document.body.createDiv(); transformed.style.transform = 'translateX(0)';
        const fixedInside = transformed.createDiv(); fixedInside.style.position = 'fixed';
        const fixedInTransformed = fixedInside.isShown();
        el.remove(); transformed.remove();
        return [attached, invisible, none, insideNone, fixed, fixedInTransformed, el.isShown(), document.body.isShown(), document.documentElement.isShown()];
      }, [true, true, false, false, false, true, false, false, false]);
      is('setCssStyles', () => { const el = createEl('div'); el.setCssStyles({ '--x': '1', fontSize: '20px' }); el.setCssStyles(null); return [el.style.getPropertyValue('--x'), el.style.fontSize]; }, ['', '20px']);
      is('setCssProps', () => {
        const el = createEl('div');
        el.setCssProps({ fontSize: '20px' }); const camel = el.style.fontSize;
        el.setCssProps({ '--x': '1', 'font-size': '12px' }); const set = [el.style.getPropertyValue('--x'), el.style.fontSize].join();
        el.setCssProps({ '--x': null, 'font-size': '' });
        return [camel, set, el.style.getPropertyValue('--x'), el.style.fontSize, el.style.length];
      }, ['', '1,12px', '', '', 0]);
      is('getCssPropertyValue', () => {
        const el = document.body.createDiv(); el.style.setProperty('--y', '  7 '); el.style.color = 'red';
        const values = [el.getCssPropertyValue('--y'), el.getCssPropertyValue('--unset'), el.getCssPropertyValue('color')]; el.remove(); return values;
      }, ['7', '', 'rgb(255, 0, 0)']);
      is('instanceOf', () => { const el = createEl('div'); return [el.instanceOf(HTMLElement), el.instanceOf(HTMLDivElement), el.instanceOf(HTMLSpanElement), (document.createTextNode('') as any).instanceOf(Text)]; }, [true, true, false, true]);
      is('doc / win / constructorWin', () => { const el = createEl('div'); return [el.doc === document, el.win === window, el.constructorWin === window, (document as any).doc === document, (document as any).win === window]; }, [true, true, true, true, true]);
      is('isActiveElement', () => { const a = document.body.createEl('input'); const b = document.body.createEl('input'); a.focus(); const result = [a.isActiveElement(), b.isActiveElement()]; a.remove(); b.remove(); return result; }, [true, false]);
      is('addEventListeners', () => { const el = createEl('div'); let n = 0; el.addEventListeners({ click: () => n++, foo: 'not a function' }); el.dispatchEvent(new Event('click')); return n; }, 1);
      return done();
    });
    expect(failures).toEqual([]);
  });

  test('event helpers', async ({ page }) => {
    await open(page);
    const failures = await page.evaluate(() => {
      const { is, done } = check;
      const click = (el: Element): boolean => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      is('on: one call, this === host, (event, matched)', () => {
        const p = createEl('div'); const item = p.createDiv('item'); const inner = item.createSpan();
        const calls: unknown[] = [];
        const result = p.on('click', '.item', function (this: unknown, _event: Event, matched: Element) { calls.push(this === p, arguments.length, matched === item); return false; });
        const notPrevented = click(inner);
        return [calls, result, notPrevented, Object.keys(p).includes('_EVENTS'), p._EVENTS.click.length, Object.keys(p._EVENTS.click[0]).sort().join()];
      }, [[true, 2, true], undefined, true, true, 1, 'callback,listener,options,selector']);
      is('nested .m > .m: one call with the inner element', () => { const p = createEl('div'); const inner = p.createDiv('m').createDiv('m'); const got: boolean[] = []; p.on('click', '.m', (_e: Event, m: Element) => got.push(m === inner)); click(inner); return got; }, [true]);
      is('the host can match, its ancestors cannot', () => {
        const ancestor = createEl('div', 'x'); const p = ancestor.createDiv('h'); const child = p.createSpan(); const got: unknown[] = [];
        p.on('click', '.h', (_e: Event, m: Element) => got.push(m === p)); p.on('click', '.x', () => got.push('ancestor'));
        click(child); return got;
      }, [true]);
      is('on twice + one off removes both and leaves an empty array', () => { const p = createEl('div'); const c = p.createDiv('i'); let n = 0; const l = () => n++; p.on('click', '.i', l); p.on('click', '.i', l); click(c); const first = n; p.off('click', '.i', l); click(c); return [first, n, p._EVENTS.click.length]; }, [2, 2, 0]);
      is('off with an equal but different options object removes nothing', () => { const p = createEl('div'); const c = p.createDiv('i'); let n = 0; const l = () => n++; p.on('click', '.i', l, { capture: true }); p.off('click', '.i', l, { capture: true }); click(c); return [n, p._EVENTS.click.length]; }, [1, 1]);
      is('off for a type nothing was registered for', () => { const p = createEl('div'); return [p.off('click', '.i', () => {}), '_EVENTS' in p]; }, [undefined, false]);
      is('{once: true} is spent by a non-matching click and the entry stays', () => { const p = createEl('div'); const c = p.createDiv('i'); const other = p.createDiv('other'); let n = 0; p.on('click', '.i', () => n++, { once: true }); click(other); click(c); return [n, p._EVENTS.click.length]; }, [0, 1]);
      is('text-node targets are ignored', () => { const p = createEl('div', 'i'); const text = p.appendChild(document.createTextNode('x')); let n = 0; p.on('foo', '.i', () => n++); text.dispatchEvent(new Event('foo', { bubbles: true })); return n; }, 0);
      is('document.on / off', () => {
        const c = document.body.createDiv('doc-item'); const got: boolean[] = [];
        const l = function (this: unknown, _e: Event, m: Element) { got.push(this === document && m === c); };
        (document as any).on('click', '.doc-item', l); click(c); (document as any).off('click', '.doc-item', l); click(c); c.remove();
        return got;
      }, [true]);
      is('onClickEvent: click and auxclick, not contextmenu', () => { const el = createEl('div'); let n = 0; const result = el.onClickEvent(() => n++); el.dispatchEvent(new MouseEvent('click')); el.dispatchEvent(new MouseEvent('auxclick')); el.dispatchEvent(new MouseEvent('contextmenu')); return [n, result]; }, [2, undefined]);
      is("trigger('click') is a plain bubbling Event", () => {
        const p = createEl('div'); const el = p.createDiv(); let event: any;
        p.addEventListener('click', (e: Event) => { event = e; });
        const result = el.trigger('click');
        return [event.constructor === Event, event.bubbles, event.cancelable, event instanceof MouseEvent, event.isTrusted, result];
      }, [true, true, false, false, false, undefined]);
      is('new MouseEvent(click)', () => { const e: any = new MouseEvent('click'); return [e.win === window, e.doc === document, e.targetNode]; }, [true, true, null]);
      is('ready(f) after load calls f synchronously', () => { let n = 0; ready(() => n++); return n; }, 1);
      is('activeWindow / activeDocument', () => activeWindow === window && activeDocument === document && Object.getOwnPropertyDescriptor(window, 'activeWindow')!.writable === true);
      is('window.moment is the module export', () => typeof moment === 'function' && moment === HakDocBase.moment && moment.locales().length > 100);
      return done();
    });
    expect(failures).toEqual([]);

    // A real, trusted click.
    await page.evaluate(() => {
      const button = document.body.createEl('button', { text: 'press', attr: { id: 'real', style: 'position:fixed;left:10px;top:10px;width:120px;height:44px' } });
      button.addEventListener('click', (event: any) => { (window as any).realClick = [event.isTrusted, event.targetNode === event.target, event.win === window, event.doc === document, event.instanceOf(MouseEvent)]; });
    });
    await page.click('#real');
    expect(await page.evaluate(() => (window as any).realClick)).toEqual([true, true, true, true, true]);
  });

  test('sleep, nextFrame, ajax and ajaxPromise against real requests', async ({ page }) => {
    await open(page);
    const result = await page.evaluate(async () => {
      const out: Record<string, unknown> = {};
      out.sleep = [await sleep(30), sleep === (window as any).sleep];
      out.nextFrame = [await nextFrame()];
      const json: any = await new Promise((resolve) => ajax({ url: '/echo', method: 'POST', data: { a: 1 }, headers: { 'X-A': 'b' }, success: (body: unknown, xhr: XMLHttpRequest) => resolve({ body, withCredentials: xhr.withCredentials }) }));
      const sent = JSON.parse(json.body);
      out.json = [typeof json.body, sent.headers['x-a'], sent.headers['content-type'].toLowerCase(), sent.body, json.withCredentials];
      const options: any = { url: '/echo', method: 'POST', data: 'raw', withCredentials: false };
      const raw: any = await new Promise((resolve) => { options.success = (body: string, xhr: XMLHttpRequest) => resolve({ sent: JSON.parse(body), withCredentials: xhr.withCredentials }); ajax(options); });
      // The caller added no Content-Type; what arrives is the browser's own default for a string body.
      out.raw = [raw.sent.body, String(raw.sent.headers['content-type']).startsWith('text/plain'), raw.withCredentials, options.req instanceof XMLHttpRequest];
      const empty: any = await new Promise((resolve) => ajax({ url: '/echo', method: 'POST', data: '', success: (body: string, xhr: XMLHttpRequest) => resolve({ sent: JSON.parse(body), withCredentials: xhr.withCredentials }) }));
      out.empty = [empty.sent.body, empty.withCredentials];
      out.status404 = await new Promise((resolve) => ajax({ url: '/missing', success: () => resolve('success'), error: (body: unknown, xhr: XMLHttpRequest) => resolve([body, xhr.status]) }));
      const text = await ajaxPromise({ url: '/json' });
      out.promise = [typeof text, text];
      out.rejected = await ajaxPromise({ url: '/unreachable' }).then(() => 'resolved', (xhr: unknown) => [xhr instanceof XMLHttpRequest, (xhr as XMLHttpRequest).status]);
      out.rejected404 = await ajaxPromise({ url: '/missing' }).then(() => 'resolved', (xhr: unknown) => [xhr instanceof XMLHttpRequest, (xhr as XMLHttpRequest).status]);
      return out;
    });
    expect(result).toEqual({
      sleep: [undefined, true],
      nextFrame: [undefined],
      json: ['string', 'b', 'application/json; charset=utf-8', '{"a":1}', true],
      raw: ['raw', true, false, true],
      empty: [null, false],
      status404: ['nope', 404],
      promise: ['string', '{"a":1}'],
      rejected: [true, 0],
      rejected404: [true, 404],
    });
  });
});

test.describe('onNodeInserted / onWindowMigrated (§7.3)', () => {
  test('fires on every insertion into a rendered document, with the shipped stylesheet', async ({ page }) => {
    await open(page);
    const result = await page.evaluate(async () => {
      const out: Record<string, unknown> = {};
      const el = createEl('div');
      let count = 0;
      const stop = el.onNodeInserted(() => count++);
      out.marked = el.className;
      document.body.appendChild(el); await sleep(120); out.inserted = count;
      el.remove(); await sleep(40); document.body.appendChild(el); await sleep(120); out.reinserted = count;
      // A registration on a descendant must not reach the parent's listener (bubbled animationstart).
      let childCount = 0;
      el.createDiv().onNodeInserted(() => childCount++); await sleep(120); out.bubbled = [count, childCount];
      stop(); out.unmarked = el.className;

      const hiddenParent = document.body.createDiv(); hiddenParent.style.display = 'none';
      const inside = createEl('div'); let insideCount = 0; inside.onNodeInserted(() => insideCount++);
      hiddenParent.appendChild(inside); await sleep(120); out.whileHidden = insideCount;
      hiddenParent.style.display = ''; await sleep(120); out.onceVisible = insideCount;

      const once = createEl('div'); let onceCount = 0; once.onNodeInserted(() => onceCount++, true);
      document.body.appendChild(once); await sleep(120); once.remove(); await sleep(40); document.body.appendChild(once); await sleep(120);
      out.once = [onceCount, once.className];

      const attached = document.body.createDiv(); await sleep(40);
      let attachedCount = 0; attached.onNodeInserted(() => attachedCount++); await sleep(120); out.alreadyAttached = attachedCount;

      const empty = document.body.createSpan(); let emptyCount = 0; empty.onNodeInserted(() => emptyCount++); await sleep(120); out.emptySpan = emptyCount;

      const two = createEl('div'); const first = two.onNodeInserted(() => {}); const second = two.onNodeInserted(() => {});
      first(); const mid = two.className; second(); out.counter = [mid, two.className];

      const same = document.body.createDiv(); let migrations = 0; const unsubscribe = same.onWindowMigrated(() => migrations++);
      same.remove(); document.body.appendChild(same); await sleep(120);
      out.singleWindow = [migrations, typeof unsubscribe];
      return out;
    });
    expect(result).toEqual({
      marked: 'node-insert-event',
      inserted: 1,
      reinserted: 2,
      bubbled: [2, 1],
      unmarked: '',
      whileHidden: 0,
      onceVisible: 1,
      once: [1, ''],
      alreadyAttached: 1,
      emptySpan: 1,
      counter: ['node-insert-event', ''],
      singleWindow: [0, 'function'],
    });
  });
});

test.describe('second realm (§2, §13)', () => {
  test('a same-origin iframe gets its own helpers and the main realm keeps its own', async ({ page }) => {
    await open(page);
    const result = await page.evaluate(async () => {
      const out: Record<string, unknown> = {};
      const frame = document.body.createEl('iframe', { attr: { src: '/frame.html' } });
      await new Promise((resolve) => frame.addEventListener('load', resolve));
      const fw = frame.contentWindow as any;
      out.before = typeof fw.createEl;
      HakDocBase.installGlobals(fw);
      out.installed = [typeof fw.createEl, typeof fw.document.body.createDiv, typeof fw.Array.prototype.first, fw.activeWindow === fw, fw.activeDocument === fw.document, fw.fish('body') === fw.document.body, fw.createEl('div').ownerDocument === fw.document, fw.moment === moment];
      out.mainIntact = [activeWindow === window, activeDocument === document, createEl('p').ownerDocument === document, fish('body') === document.body, document.body.doc === document, document.body.constructorWin === window];
      const again = fw.createEl; HakDocBase.installGlobals(fw); out.idempotent = fw.createEl === again;
      // Non-enumerable in the frame's realm too: `for...in` over one of its arrays sees only indices.
      out.forIn = fw.eval('var keys = []; for (var k in [1]) keys.push(k); keys.join()');

      // A main-realm element moved into the frame's document.
      const el = createEl('div'); fw.document.body.appendChild(el);
      out.moved = [el.win === fw, el.doc === fw.document, el.constructorWin === window, el instanceof fw.HTMLElement, el.instanceOf(fw.HTMLElement)];
      // Its helpers still create from the main document; appending adopts the node.
      const span = el.createEl('span');
      out.adopted = [span.ownerDocument === fw.document, span instanceof HTMLSpanElement, span.parentNode === el];
      // A frame-realm element in the main document.
      const foreign = fw.createEl('div'); document.body.appendChild(foreign);
      out.foreign = [foreign.win === window, foreign.constructorWin === fw, foreign instanceof HTMLElement, foreign.instanceOf(HTMLElement)];
      // Delegation on a main-realm host that lives in the frame, with a frame-realm target.
      const host = createEl('div'); fw.document.body.appendChild(host); const target = fw.createEl('b', { cls: 'pick' }); host.appendChild(target);
      let matched: unknown; host.on('click', '.pick', (_e: Event, m: Element) => { matched = m; });
      target.dispatchEvent(new fw.MouseEvent('click', { bubbles: true, view: fw }));
      out.delegation = matched === target;
      const event = new fw.MouseEvent('click', { view: fw });
      out.frameEvent = [event.win === fw, event.doc === fw.document, event.instanceOf(MouseEvent), event instanceof MouseEvent];

      // isActiveElement walks up through the enclosing iframe to the window that is `activeWindow`.
      const input = createEl('input'); fw.document.body.appendChild(input); const idle = createEl('input'); fw.document.body.appendChild(idle);
      input.focus();
      out.activeInFrame = [fw.document.activeElement === input, document.activeElement === frame, input.isActiveElement(), idle.isActiveElement()];
      // Once focus moves to the main document, the element in the frame is no longer the active one.
      const outside = document.body.createEl('input'); outside.focus();
      out.activeAfterLeaving = [input.isActiveElement(), outside.isActiveElement()];
      outside.remove();

      // onWindowMigrated needs the node-inserted rule in the destination document too.
      const style = fw.document.head.appendChild(fw.document.createElement('style'));
      style.textContent = '@keyframes node-inserted{from{outline-color:#fff}to{outline-color:#000}}.node-insert-event{animation-duration:.01s;animation-name:node-inserted}';
      const traveller = document.body.createDiv({ text: 'x' }); const seen: string[] = [];
      traveller.onWindowMigrated((win: Window) => seen.push(win === fw ? 'frame' : win === window ? 'main' : 'other'));
      await sleep(120); fw.document.body.appendChild(traveller); await sleep(160); document.body.appendChild(traveller); await sleep(160);
      out.migrated = seen;
      return out;
    });
    expect(result).toEqual({
      before: 'undefined',
      installed: ['function', 'function', 'function', true, true, true, true, true],
      mainIntact: [true, true, true, true, true, true],
      idempotent: true,
      forIn: '0',
      moved: [true, true, true, false, true],
      adopted: [true, true, true],
      foreign: [true, true, false, true],
      delegation: true,
      frameEvent: [true, true, true, false],
      activeInFrame: [true, true, true, false],
      activeAfterLeaving: [false, true],
      migrated: ['frame', 'main'],
    });
  });
});

test.describe('Platform profile (architecture principle 7, §12)', () => {
  test('mobile-class flags, user-agent flags and live phone/tablet body classes', async ({ page }) => {
    await open(page);
    const read = () => page.evaluate(() => {
      const P = HakDocBase.Platform;
      return {
        profile: [P.isMobile, P.isMobileApp, P.isDesktop, P.isDesktopApp, P.isIosApp, P.isAndroidApp],
        os: [P.isMacOS, P.isWin, P.isLinux],
        safari: P.isSafari,
        phone: P.isPhone,
        tablet: P.isTablet,
        caps: [P.canPopoutWindow, P.canOpenExternalFiles, P.canExportPdf, P.canUseSystemTrash, P.canSplit, P.canStackTabs, P.canDisplayRibbon, P.canPinSidebar],
        classes: document.body.className.split(/\s+/).filter(Boolean).sort(),
        userAgent: navigator.userAgent,
        tabletQuery: matchMedia('(min-width: 600px) and (min-height: 600px)').matches,
      };
    });
    const settle = async (size: { width: number; height: number }) => {
      await page.setViewportSize(size);
      await page.waitForFunction((wide) => matchMedia('(min-width: 600px) and (min-height: 600px)').matches === wide && HakDocBase.Platform.isTablet === wide, size.width >= 600 && size.height >= 600);
    };

    await settle({ width: 1200, height: 800 });
    await page.evaluate(() => { document.body.className = 'theme-dark custom'; HakDocBase.applyPlatformBodyClasses(document); });
    const wide = await read();

    // The same rules, written out independently from the user agent the browser really sent.
    const ua = wide.userAgent;
    const os = ua.includes('Win') ? 'windows' : ua.includes('Mac') ? 'macos' : ua.includes('X11') || ua.includes('Linux') ? 'linux' : null;
    const lower = ua.toLowerCase();
    const beforeSafari = lower.includes('safari') ? lower.slice(0, lower.indexOf('safari')) : null;
    const safari = beforeSafari !== null && !beforeSafari.includes('chrome') && !beforeSafari.includes('android');
    const osClass = os === 'macos' ? ['mod-macos'] : os === 'windows' ? ['mod-windows'] : os === 'linux' ? ['mod-linux'] : [];
    const deviceClass = /Android/.test(ua) ? ['is-android'] : /iPhone|iPad|iPod/.test(ua) ? ['is-ios'] : [];
    const fixed = ['custom', 'theme-dark', 'is-mobile', ...osClass, ...deviceClass, ...(os === 'macos' ? [] : ['styled-scrollbars'])];

    expect(wide.profile).toEqual([true, true, false, false, false, false]);
    expect(wide.os).toEqual([os === 'macos', os === 'windows', os === 'linux']);
    expect(wide.safari).toBe(safari);
    expect([wide.phone, wide.tablet]).toEqual([false, true]);
    expect(wide.caps).toEqual([false, false, true, true, true, true, true, true]);
    expect(wide.classes).toEqual([...fixed, 'is-tablet'].sort());

    // Narrow: phone. No reload, no second call: flags and classes follow the viewport.
    await settle({ width: 390, height: 800 });
    const narrow = await read();
    expect([narrow.phone, narrow.tablet]).toEqual([true, false]);
    expect(narrow.caps).toEqual([false, false, true, true, false, false, false, false]);
    expect(narrow.classes).toEqual([...fixed, 'is-phone'].sort());

    // Wide but short is still a phone: both dimensions must reach 600px.
    await settle({ width: 1200, height: 500 });
    expect((await read()).classes).toEqual([...fixed, 'is-phone'].sort());

    await settle({ width: 800, height: 600 });
    const back = await read();
    expect([back.phone, back.tablet]).toEqual([false, true]);
    expect(back.classes).toEqual([...fixed, 'is-tablet'].sort());
  });
});

test.describe('Keymap with real key presses (plugin-loader §6.12)', () => {
  test('dispatches to the active scope, false prevents the default, a pushed scope shields the root', async ({ page }) => {
    await open(page);
    const mac = await page.evaluate(() => {
      const { Keymap, Scope, Platform } = HakDocBase;
      const w = window as any;
      const root = new Scope();
      const keymap = new Keymap(root);
      keymap.listen(window);
      w.keys = [];
      root.register(['Mod', 'Shift'], 'L', (_e: KeyboardEvent, ctx: any) => { w.keys.push(`root L ${ctx.modifiers}`); return false; });
      root.register(['Mod'], 'p', () => { w.keys.push('root p'); return false; });
      root.register([], 'Escape', () => { w.keys.push('root esc'); });
      window.addEventListener('keydown', (e) => { if (!['Meta', 'Control', 'Shift', 'Alt'].includes(e.key)) w.keys.push(`default ${e.key} ${e.defaultPrevented ? 'prevented' : 'kept'}`); });
      w.keymap = keymap;
      w.modal = new Scope();
      w.modal.register([], 'Escape', () => { w.keys.push('modal esc'); return false; });
      return Platform.isMacOS as boolean;
    });
    const mod = mac ? 'Meta' : 'Control';
    const modName = mac ? 'Meta' : 'Ctrl';
    const take = () => page.evaluate(() => (window as any).keys.splice(0));

    await page.keyboard.press(`${mod}+Shift+KeyL`);
    await page.keyboard.press(`${mod}+KeyP`);
    await page.keyboard.press('KeyP');
    await page.keyboard.press('Escape');
    expect(await take()).toEqual([`root L ${modName},Shift`, 'default L prevented', 'root p', 'default p prevented', 'default p kept', 'root esc', 'default Escape kept']);

    await page.evaluate(() => (window as any).keymap.pushScope((window as any).modal));
    await page.keyboard.press('Escape');
    await page.keyboard.press(`${mod}+KeyP`);
    expect(await take()).toEqual(['modal esc', 'default Escape prevented', 'default p kept']);

    await page.evaluate(() => (window as any).keymap.popScope((window as any).modal));
    await page.keyboard.press('Escape');
    expect(await take()).toEqual(['root esc', 'default Escape kept']);
  });
});
