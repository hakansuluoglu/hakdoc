# Global environment and DOM extensions a plugin sees

Compat spec for HakDoc v2. Scope: everything a community plugin can touch *before* it holds any `obsidian` API object:
prototype extensions, global functions/values, event helpers, window-level objects, and the `<body>` / root-container
contract. Reference build: Obsidian desktop **1.15.1** renderer bundle; public typings **1.16.0**.

## What implementers must do

1. Ship one idempotent installer, `installGlobals(win: Window)`, that adds every helper in sections 3-9 to the given
   window's prototypes and globals. Run it on the main window before any app or plugin code, and again on every extra
   same-origin window/iframe document HakDoc hands to plugins (prototypes are per-realm).
2. Keep the four definition styles of section 2: Array/String/Object/Math/Number additions **must be non-enumerable**
   (plugins `for...in` over arrays); the DOM helpers may be enumerable.
3. Implement `createEl` with the exact 14-step order of section 6 (option keys, then callback-before-attach, then
   `parent`/`prepend`, then the `on*` listener keys), and `on()/off()` delegation with the exact matching rules of
   section 7.
4. Add to HakDoc's own stylesheet a keyframes rule named `node-inserted` and a class `node-insert-event` that applies it
   with a very short duration; `onNodeInserted` / `onWindowMigrated` depend on the resulting `animationstart` event
   (Dataview's auto-refresh uses `onNodeInserted` + `isShown`).
5. Expose as real window properties (bare identifiers must resolve): `app`, `moment`, `activeWindow`, `activeDocument`,
   `createEl`, `createDiv`, `createSpan`, `createSvg`, `createFragment`, `fish`, `fishAll`, `ajax`, `ajaxPromise`, `ready`,
   `sleep`, `nextFrame`, `isBoolean`, `request`, `requestUrl`, `Notice`, `DOMPurify`, **`CodeMirror`** (a minimal
   CodeMirror-5-style mode registry; Dataview and Templater dereference it unguarded while loading, section 10.1), and
   (lazily, through the `load*()` exports) `Prism`, `MathJax`, `mermaid`. `pdfjsLib`, `PIXI`, `pele` are upstream lazy
   globals that are out of scope until a plugin needs them. Do **not** define `require`, `electron`, `Capacitor` on
   `window`; `process` and `Buffer` stay undefined for now and are open points (sections 10 and 16).
6. Maintain the `<body>` class contract of section 12 (`theme-dark|theme-light`, `mod-macos|mod-windows|mod-linux`,
   `is-mobile`, `is-phone|is-tablet`, `is-ios|is-android`, `is-focused`, `show-inline-title`, `show-view-header`,
   `show-ribbon`, `is-floating-nav`, `auto-full-screen`, `styled-scrollbars`, `mod-rtl`, `obsidian-app`; the five
   config-driven ones default to **present**) and the root containers
   `body > .app-container > (.horizontal-main-container > .workspace) + .status-bar`. All of it must be in place before the
   first community plugin's `onload`.
7. HakDoc has no popout windows: `activeWindow === window` and `activeDocument === document` always, but both must stay
   writable globals, and `el.win`, `el.doc`, `evt.win`, `evt.doc`, `instanceOf` must still exist and work (section 13).
8. Unit-test from the vectors in section 15; they are recorded outputs of the real extension script.
9. Before fixing the `Platform` flags, read section 16: Templater calls Node `require` on its `onload` path whenever
   `Platform.isDesktop` is true.

## 1. Evidence and conventions

Every non-obvious claim carries one of these tags.

| Tag | Meaning |
|---|---|
| (verified: E) | Read in the DOM-extension script `enhance.js` of the 1.15.1 bundle (12.7 kB, one installer function). |
| (verified: P) | Measured: `enhance.js` loaded into headless Chrome 159 and probed. Scripts and raw output: `.research/globals/probe*.mjs`, `probe-result.json` (git-ignored). |
| (verified: A) | Read in `app.js` / `index.html` of the 1.15.1 bundle. |
| (verified: C) | Selector present in the bundle's `app.css` (presence only). |
| (verified: T) | Declared in the public typings `node_modules/obsidian/obsidian.d.ts` 1.16.0. |
| (verified: D) | Public documentation / public plugin source, URL given. |
| (verified: B) | Read in the released `main.js` of an acceptance-set plugin (static scan plus a parse to tell load-time code from lazy code; nothing was executed). Versions: Dataview 0.5.68, Templater 2.27.0, Calendar 2.0.0, Tasks 8.7.0, Kanban 2.0.51, Style Settings 1.0.9, Copilot 4.2.0, Voice 1.18.1. |
| (verified: S) | Present in another researcher's recorded DOM snapshots of a sandbox 1.15.1 instance (`.research/dom/`, git-ignored). |
| (inferred) | Not directly observed; reasoning given. |

A second, independent pass re-checked this document against the same bundle without running it; its results are in the
verification log at the end. Tags B and S were added by that pass.

Version skew to keep in mind: the bundle is 1.15.1, the typings are 1.16.0. Differences are listed in section 14.

The extension script was only executed in Chromium. Layout-dependent results (`isShown`, `innerWidth`, `onNodeInserted`)
were not measured in WebKit; see Risks.

## 2. Installation model

(verified: E, P) The whole extension layer is one zero-argument function that only reads the realm globals `window` and
`document`. It is called once at load, and the function object itself is stored as `window.globalEnhance`. For every
additional realm the app creates, the app takes the function's source text and evaluates it inside that realm, so each
realm gets its own copy bound to its own `window`/`document` (verified: A). "Additional realm" is not only popout
windows: the same installation is done for the same-origin `<iframe>` the app uses for an iframe-hosted embedded editor
(which also receives `iframeWindow.app = app` and the body tooltip delegation), for the hidden print-to-PDF window and
for the canvas image-export window (verified: A — four call sites of the re-install helper).

Consequences that plugins can observe:

- Helpers that create nodes (`createEl`, `createSvg`, `createFragment`, `appendText`, `Element.prepend` polyfill) use the
  **document of the realm that owns the function**, not the document of the receiver. A main-window element that lives in
  another document and calls `el.createEl('span')` creates the span from the main document; appending adopts it
  (`ownerDocument` changes, constructor realm does not). (verified: P)
- `globalEnhance` is defined on the main window only; child windows do not get their own `globalEnhance`. (verified: P)

Four definition styles are used; HakDoc should reproduce at least the enumerability of style S1.

| Style | Semantics | Used for |
|---|---|---|
| **S1** define-if-falsy, `enumerable:false, writable:true, configurable:true` | Skipped when the target already has a truthy property of that name (so native implementations win). | `Object.isEmpty`; `URL.parse`, `URL.canParse`; `Array.prototype.{first,last,contains,remove,shuffle,unique}`; `Math.{clamp,square}`; `String.isString`; `String.prototype.{contains,startsWith,endsWith,format}`; `Number.isNumber`; `window.isBoolean`; `Element.prototype.{matchParent,isActiveElement}`; `{Element,Document,DocumentFragment}.prototype.prepend`; `HTMLElement.prototype.{isShown,setCssStyles,setCssProps,addEventListeners}`; `SVGElement.prototype.{setCssStyles,setCssProps}` |
| **S2** getter only, `enumerable:false, configurable:true`, no setter | Assignment throws in strict mode. | `Node.prototype.{doc,win}`; `HTMLElement.prototype.{innerWidth,innerHeight}`; `UIEvent.prototype.{targetNode,win,doc}` |
| **S3** plain assignment (enumerable, writable, configurable), always overwrites | | every other prototype method and every `window.*` function/value in this document |
| **S4** plain assignment only if absent | | `Object.hasOwn`, `Object.each`, `Array.combine`, `HTMLElement.prototype.{show,hide,toggle,toggleVisibility}` |

(verified: P — property descriptors diffed before/after loading the script.) In current Chromium `startsWith`, `endsWith`,
`prepend`, `URL.parse`, `URL.canParse`, `Object.hasOwn` and `Array.prototype.findLastIndex` are native and left untouched.

## 3. Language-level extensions

All (verified: E, P) unless tagged otherwise. "ret" = return value.

| Name | Signature | Behaviour | Notes |
|---|---|---|---|
| `Object.isEmpty` | `(object) => boolean` | `true` iff the value has no own enumerable string-keyed property. | `null`/`undefined` -> `true` (no throw). `[]`, `''` -> `true`; `[1]`, `'a'` -> `false`. Inherited-only props -> `true`. |
| `Object.each` | `(object, callback(value, key), context?) => boolean` | Iterates own enumerable keys in `for...in` order, calling `callback.call(context, value, key)`. Stops and returns `false` as soon as a callback returns exactly `false`; otherwise returns `true`. | Other falsy returns (`0`, `undefined`) do not stop. `null` object -> `true`. |
| `Array.combine` | `(arrays: T[][]) => T[]` | New array: one-level concatenation of the inner arrays. | `[]` -> `[]`. |
| `Array.prototype.first` | `() => T \| undefined` | Element 0, or `undefined` when empty. | |
| `Array.prototype.last` | `() => T \| undefined` | Last element, or `undefined` when empty. | |
| `Array.prototype.contains` | `(target) => boolean` | **Is the same function object as** `Array.prototype.includes`. | SameValueZero: `[NaN].contains(NaN)` is `true`. Accepts `fromIndex` like `includes`. |
| `Array.prototype.remove` | `(target) => void` | Removes every `===`-equal element in place. ret `undefined`. | Not chainable. `NaN` is never removed. |
| `Array.prototype.shuffle` | `() => this` | In-place Fisher-Yates using `Math.random`; ret the same array. | |
| `Array.prototype.unique` | `() => T[]` | New array of distinct values in first-occurrence order (Set semantics). | Original untouched. `[NaN, NaN, 0, -0].unique().length === 2`. |
| `Array.prototype.findLastIndex` | `(predicate) => number` | Native ES2023; the 1.15.1 script does not define it. | (verified: T, P) Polyfill only if a target browser lacks it. |
| `Math.clamp` | `(value, min, max) => number` | `min(max(value, min), max)`. | When `min > max` the result is `max`. `NaN` -> `NaN`. |
| `Math.square` | `(value) => number` | `value * value`. | |
| `String.isString` | `(obj) => boolean` | `typeof obj === 'string'` or `obj instanceof String`. | |
| `String.prototype.contains` | `(target) => boolean` | **Same function object as** `String.prototype.includes`. | |
| `String.prototype.startsWith` / `endsWith` | standard | Native; only polyfilled when missing. | |
| `String.prototype.format` | `(...args) => string` | Replaces each `{n}` (n = decimal digits) with `args[n]` stringified; placeholders whose argument is `undefined` are left verbatim. | `'{0}'.format(null)` -> `'null'`; `'{0}'.format(0)` -> `'0'`; `'{00}'`, `'{x}'`, `'{-1}'` are never replaced; an array argument is joined with commas. |
| `Number.isNumber` | `(obj) => boolean` | `typeof obj === 'number'`. | `NaN` and `Infinity` -> `true`; `new Number(1)` -> `false`. |
| `isBoolean` (global) | `(obj) => boolean` | `typeof obj === 'boolean'`. | `new Boolean(true)` -> `false`. |

Shims the script installs that are **not in the typings** (all verified: E):

| Shim | Behaviour |
|---|---|
| `Object.hasOwn` | Polyfilled when missing. |
| `window.TouchEvent` | If undefined, set to an empty function so `x instanceof TouchEvent` does not throw (desktop Safari/Firefox). |
| `window.matchMedia` | If the returned `MediaQueryList` lacks `addEventListener`, `matchMedia` is wrapped so results get `addEventListener`/`removeEventListener` mapped onto `addListener`/`removeListener`. |
| `window.ResizeObserver` | If missing, replaced by a class whose `observe`/`unobserve`/`disconnect` do nothing. |
| `URL.parse(url, base?)` | Returns a `URL`, or `null` instead of throwing. `URL.canParse` is `URL.parse(...) !== null`. Needed on Safari < 18. |
| `prepend(...nodesOrStrings)` on Element/Document/DocumentFragment | Polyfill of the standard method. |

## 4. `Node.prototype`

All (verified: E, P). Defined on `Node`, so Elements, Documents, DocumentFragments and Text nodes inherit them.

| Name | Signature | Behaviour | Notes |
|---|---|---|---|
| `detach` | `() => void` | Removes the node from its parent if it has one. | Safe to call repeatedly. |
| `empty` | `() => void` | Removes all child nodes (elements, text, comments), last first. | |
| `insertAfter` | `<T extends Node>(node: T, child: Node \| null) => T` | Truthy `child`: inserts `node` before `child.nextSibling`. Falsy `child` (`null` **or** `undefined`): inserts `node` as the first child. ret `node`. | A `child` that is not a child of the receiver throws `NotFoundError` when it has a next sibling, otherwise the node is silently appended. |
| `indexOf` | `(other: Node) => number` | Index of `other` in `childNodes` (all node types counted), `-1` if absent. | `null` -> `-1`. |
| `setChildrenInPlace` | `(children: Node[]) => void` | Makes the child list equal to `children` with minimal DOM work: existing children not in the list are removed, missing/misplaced ones are inserted at the right position, children already in the right relative position are **not touched** (no remove/re-add, so focus, scroll and iframes survive). | Probe: `[a,b,c]` -> `[a,c]` produced exactly one removal and zero insertions. `[]` empties. |
| `appendText` | `(val: string) => void` | Appends a new text node. | Non-strings are stringified by the DOM (`null` -> `"null"`). ret `undefined`, not chainable. |
| `instanceOf` | `(type: Constructor) => boolean` | `true` if `this instanceof type`, or if the receiver is an instance of the same-**named** constructor on `this.win`, or on `this.constructorWin`. | Cross-realm safe replacement for `instanceof`. Name-based: relies on `type.name`. Deprecated in 1.16 typings but ubiquitous in existing plugins. |
| `doc` (getter) | `Document` | `ownerDocument`, falling back to the realm's global `document`. | For a Document node `ownerDocument` is `null`, so `anyDocument.doc` is the **global** document of the realm that defined the getter. |
| `win` (getter) | `Window` | `this.doc.defaultView`, falling back to the realm's `window`. | Changes when the node is moved to another window's document. |
| `constructorWin` | `Window` | Plain data property on the prototype, set to the realm's `window`. | Does not change when a node moves between windows. Writable. |
| `createEl` | `(tag, o?: DomElementInfo \| string, callback?) => HTMLElement` | String `o` becomes `{cls: o}`; a missing `o` becomes `{}`; then **`o.parent` is overwritten with the receiver on the caller's own object** and global `createEl` is called. | Mutates the passed options object. An explicit `parent` in `o` is ignored. |
| `createDiv` | `(o?, callback?) => HTMLDivElement` | `this.createEl('div', o, callback)`. | |
| `createSpan` | `(o?, callback?) => HTMLSpanElement` | `this.createEl('span', o, callback)`. | |
| `createSvg` | `(tag, o?: SvgElementInfo \| string, callback?) => SVGElement` | As `createEl` but routes to global `createSvg`. | |

`window` itself is not a Node: `window.doc`, `window.win`, `window.on` are `undefined` (verified: P).

## 5. `Element`, `HTMLElement`, `SVGElement`, `Document`, `DocumentFragment`

### 5.1 `Element.prototype` (HTML and SVG elements)

All (verified: E, P). None of the mutators returns `this`; **nothing here is chainable** (ret `undefined`).

| Name | Signature | Behaviour | Notes |
|---|---|---|---|
| `getText` | `() => string` | The element's `textContent`. | |
| `setText` | `(val: string \| DocumentFragment \| Node) => void` | If `val` is a Node or DocumentFragment: empties the element, then appends `val` (moves it; a fragment ends up empty). Otherwise sets `textContent` to `val`, stringifying non-strings. | `null` -> `"null"`, `undefined` -> `"undefined"`, `5` -> `"5"`. Never parses HTML. |
| `addClass` | `(...classes: string[]) => void` | `classList.add` for each argument, one at a time. | `addClass()` is a no-op. A token that is empty or contains whitespace **throws** a `DOMException` (earlier tokens stay added). `addClass(['a','b'])` adds the single class `"a,b"`. |
| `addClasses` | `(classes: string[]) => void` | Same, for an array. | `null`/`undefined` -> no-op. |
| `removeClass` | `(...classes: string[]) => void` | `classList.remove` for each argument. | Unknown classes ignored. |
| `removeClasses` | `(classes: string[]) => void` | Same, for an array. | `null` **throws** `TypeError` (asymmetric with `addClasses`). |
| `toggleClass` | `(classes: string \| string[], value: boolean) => void` | Truthy `value`: add all; falsy `value`: remove all. | Not a flip: `toggleClass('a')` with no second argument always **removes**. |
| `hasClass` | `(cls: string) => boolean` | `classList.contains(cls)`. | `hasClass('a b')` is `false`. |
| `setAttr` | `(name: string, value: string \| number \| boolean \| null) => void` | `value === null` removes the attribute; anything else sets `String(value)`. | `false` -> `"false"`, `undefined` -> `"undefined"` (attribute stays). |
| `setAttrs` | `(obj: Record<string, string \| number \| boolean \| null>) => void` | `setAttr` for each own enumerable key. | `null`/`undefined` object -> no-op. |
| `getAttr` | `(name: string) => string \| null` | **Same function object as** `getAttribute`. | |
| `matchParent` | `(selector: string, lastParent?: Element) => Element \| null` | Closest match walking up from **the element itself**; `lastParent` is the last element tested (inclusive) and the walk stops there. | Without `lastParent` it equals `closest(selector)`. Invalid selector throws. |
| `getCssPropertyValue` | `(property: string, pseudoElement?: string) => string` | Computed value via `getComputedStyle(this, pseudoElement)`, trimmed. | Unset custom property -> `""`. Colours come back resolved (`rgb(...)`). |
| `isActiveElement` | `() => boolean` | True when the element is its document's `activeElement`, every enclosing `<iframe>` is its parent document's `activeElement`, and the top document's window is `activeWindow`. | |
| `find` | `(selector) => Element \| null` | `querySelector`. | |
| `findAll` | `(selector) => HTMLElement[]` | `querySelectorAll` as a real Array. | |
| `findAllSelf` | `(selector) => HTMLElement[]` | As `findAll`, with the receiver prepended when it matches itself. | |

### 5.2 `HTMLElement.prototype` only

(verified: E, P) `SVGElement` does **not** get `show`, `hide`, `toggle`, `toggleVisibility`, `isShown`, `innerWidth`,
`innerHeight`, `on`, `off`, `onClickEvent`, `trigger`, `onNodeInserted`, `onWindowMigrated`.

| Name | Signature | Behaviour | Notes |
|---|---|---|---|
| `hide` | `() => void` | If the **inline** `display` is not already `none`: sets inline `display: none`, saving a non-empty previous inline value in the `data-display` attribute (and removing that attribute when there was none). | Second `hide()` is a no-op and keeps `data-display`. |
| `show` | `() => void` | Only when inline `display` is `none`: restores inline `display` from `data-display` (or to empty) and removes the attribute. | Does nothing for an element hidden by a stylesheet rule. |
| `toggle` | `(show: boolean) => void` | Truthy -> `show()`, falsy (including omitted) -> `hide()`. | |
| `toggleVisibility` | `(visible: boolean) => void` | Truthy -> inline `visibility` cleared; falsy -> inline `visibility: hidden`. | |
| `isShown` | `() => boolean` | `!!this.offsetParent`. | `false` when detached, when it or an ancestor is `display:none`, for `<body>`/`<html>`, and for `position:fixed` elements whose containing block is the viewport. `visibility:hidden` still counts as shown. With a fixed-position containing block on an ancestor (transform, `contain`), fixed elements report `true`. |
| `innerWidth` (getter) | `number` | `scrollWidth` minus computed left and right padding. | Scroll size, so overflow counts. Detached -> `0`. |
| `innerHeight` (getter) | `number` | `scrollHeight` minus computed top and bottom padding. | |
| `addEventListeners` | `(listeners: Record<string, Function>) => void` | `addEventListener(key, fn)` for each own key whose value is a function. | Not in the typings. |

### 5.3 `HTMLElement.prototype` and `SVGElement.prototype`

| Name | Signature | Behaviour | Notes |
|---|---|---|---|
| `setCssStyles` | `(styles: Partial<CSSStyleDeclaration>) => void` | For each own key: `this.style[key] = value`. | camelCase keys work; custom properties (`--x`) are silently ignored here. `null` argument -> no-op. (verified: P) |
| `setCssProps` | `(props: Record<string, string>) => void` | For each own key: `this.style.setProperty(key, value)`. | Dashed names and custom properties work; camelCase keys are ignored. A `null` or `''` value removes the property. (verified: P) |

### 5.4 `Document.prototype`, `DocumentFragment.prototype`

(verified: E, P)

- `Document.prototype`: `on`, `off` (section 7) plus the `Node` helpers. **No** `find`/`findAll`/`fish`, `onClickEvent`, `trigger` or class helpers on documents.
- `DocumentFragment.prototype`: `find`, `findAll` (no `findAllSelf`) plus the `Node` helpers.

## 6. Element factories and the option bags

### 6.1 `createEl(tag, o?, callback?)` — exact processing order

(verified: E; every step probed, P.) Global `createEl` and `Node.prototype.createEl` share this path.

1. Create the element with the realm document's `createElement(tag)`.
2. If `o` is a string, treat it as `{ cls: o }`. `null`/`undefined`/`''` `o` means no options.
3. `cls` — applied only when truthy. Array: `className = cls.join(' ')` (an empty array therefore produces an empty `class` attribute). String: `className = cls` (space-separated lists are fine).
4. `text` — applied only when truthy, via `setText` (so a Node/DocumentFragment is moved in; `''` and `0` are skipped).
5. `attr` — applied only when truthy, via `setAttrs` (`null` value removes, everything else is stringified). Runs after `cls`, so `attr.class` overrides `cls`.
6. `title` — applied when `!== undefined`: assigns the `title` property (`''` yields an empty attribute, `null` yields `"null"`).
7. `value` — applied when `!== undefined` **and** the element is an `<input>`, `<select>` or `<option>`: assigns `.value`. Ignored for `<textarea>`, `<button>` and everything else. On a fresh `<select>` it has no visible effect (no options yet).
8. `type` — applied when truthy: `<input>` gets `.type = type`; `<style>` gets a `type` attribute. Ignored elsewhere (including `<button>`). Note that `value` is assigned before `type`.
9. `placeholder` — applied when truthy and the element is an `<input>`. Ignored for `<textarea>`.
10. `href` — applied when truthy and the element is `<a>`, `<link>` or `<base>`: assigns `.href`.
11. `callback(el)` — called if given, **before** the element is attached (its `parentNode` is `null`), after steps 3-10.
12. `parent` — if truthy: `prepend` truthy -> inserted as the parent's first child; otherwise appended.
13. Event shorthand (not in the typings): for each own key of `o` that starts with `on` and whose value is a function, `addEventListener(key.substring(2), value)`. The remainder is used verbatim, so `onclick` listens for `click` and `onFoo` for `Foo`. Non-function values are ignored (no inline handler attribute is created).
14. Return the element (typed by tag; unknown keys such as `id`, `style`, `innerHTML` are ignored).

`createDiv(o?, cb?)` and `createSpan(o?, cb?)` are `createEl('div' | 'span', o, cb)`.

### 6.2 `createSvg(tag, o?, callback?)`

(verified: E, P)

1. Create with `createElementNS('http://www.w3.org/2000/svg', tag)`.
2. String `o` -> `{ cls: o }`. Only `cls`, `attr`, `parent`, `prepend` are read; `text`, `title`, `on*` keys are ignored.
3. `cls` truthy: array -> each entry added through `classList.add`; string -> added as **one** token. A string containing a space throws a `DOMException` (the typings claim space-separated strings are allowed; the 1.15.1 behaviour is to throw). HakDoc may split on whitespace instead: that is a strict superset and cannot break a plugin that works upstream.
4. `attr` via `setAttrs`; then `callback(el)` before attachment; then `parent`/`prepend` as in `createEl`; return.

### 6.3 `createFragment(callback?)`

(verified: E, P) New `DocumentFragment` from the realm document; `callback(fragment)` if given; returns the fragment.

### 6.4 `fish` / `fishAll`

(verified: E, P) `fish(selector)` is `document.querySelector(selector)`; `fishAll(selector)` is `document.querySelectorAll`
as a real Array. Both always search the realm's own document (not `activeDocument`).

## 7. Event helpers

### 7.1 Delegation: `on` / `off` (HTMLElement and Document)

(verified: E, P)

`host.on(type, selector, listener, options?)`:

- Bookkeeping lives in a lazily created own, enumerable property `host._EVENTS`: an object keyed by event type whose values
  are arrays of `{ selector, listener, options, callback }` in registration order, where `callback` is the wrapper actually
  passed to `addEventListener(type, callback, options)`.
- When the wrapper runs it takes `event.target`; if the target is an Element it computes
  `target.matchParent(selector, event.currentTarget)`, i.e. the **innermost** element between the target and the host
  (both inclusive) that matches. If there is one, it calls `listener.call(host, event, matchedElement)`.
- At most one call per event per registration, even when several ancestors match. Elements above the host never match.
  The host itself can be the match.
- The listener's return value is ignored (`return false` does not prevent default).
- Targets that are not Elements (text nodes) are ignored.
- `options` is passed through untouched (`true`, `{capture}`, `{passive}`, `{once}`...). Quirk: with `{ once: true }` the
  browser removes the wrapper after the first event of that type **whether or not the selector matched**, and the
  `_EVENTS` entry stays behind.
- No de-duplication: registering the same triple twice calls the listener twice.
- Returns `undefined`.

`host.off(type, selector, listener, options?)`:

- No-op when nothing was registered for that type.
- Removes **every** entry whose `selector`, `listener` and `options` are all strictly equal (`===`) to the arguments, and
  calls `removeEventListener(type, entry.callback, options)` for each. `options` objects are compared by identity: a fresh
  `{capture: true}` literal does not match the one given to `on`.
- Leaves an empty array in `_EVENTS[type]`.

### 7.2 `onClickEvent`, `trigger`

(verified: E, P)

| Name | Signature | Behaviour |
|---|---|---|
| `onClickEvent` | `(listener: (ev: MouseEvent) => any, options?) => void` | Registers the same listener for both `click` and `auxclick`. No matching removal helper. |
| `trigger` | `(eventType: string) => void` | Dispatches a synthetic plain `Event` of that type with `bubbles: true`, `cancelable: false`. It is a plain `Event` even for `'click'` (not a `MouseEvent`), and `isTrusted` is `false`. The event object is created from the installing realm's `document`, not from the receiver's own document (verified: E). |

### 7.3 `onNodeInserted`, `onWindowMigrated`

(verified: E, P)

`el.onNodeInserted(listener: () => any, once?: boolean): () => void`

- Adds the class `node-insert-event` to the element and listens for `animationstart` on it. A per-element counter (kept
  outside the element) tracks how many registrations are active.
- The listener fires when an `animationstart` arrives with `animationName === 'node-inserted'`, `event.target === el`
  (bubbled events from descendants are ignored) and `el.isShown()`. With `once`, the registration is removed before the
  listener is called.
- The returned function removes that registration, decrements the counter and removes the class when it reaches zero.
  It is not guarded against being called twice.
- Requires stylesheet support: a keyframes rule named `node-inserted` and a rule that gives `.node-insert-event` that
  animation with a very short duration (verified: C). HakDoc must ship its own equivalent rule; any two-step keyframe on
  a visually inert property works (verified: P with a minimal re-written rule).
- Observed firing behaviour (verified: P): fires on every (re)insertion into a rendered document; fires immediately if the
  element is already attached and visible when registered; does not fire while an ancestor is `display:none` and fires
  when that ancestor becomes visible; fires for empty `<div>`/`<span>`; does **not** fire if the element's
  `animation-name` is overridden by a higher-priority declaration.

`el.onWindowMigrated(listener: (win: Window) => any): () => void`

- Remembers `el.win`, then uses `onNodeInserted` (not once). After each insertion, if `el.win` differs from the remembered
  window it updates the memory and calls `listener(newWin)`. Returns the unsubscribe function.
- Only works when the destination document also has the `node-inserted` rule (verified: P — no callback without it).
- In HakDoc (single window) the listener never fires; the function must still exist and return a callable.

## 8. Event object extensions

(verified: E, P) Installed on `UIEvent.prototype`, so they exist on Mouse/Pointer/Keyboard/Touch/Drag/Input/Focus/Wheel/
Composition events and **not** on plain `Event`, `CustomEvent`, `ClipboardEvent`, `AnimationEvent`, `TransitionEvent`.

| Name | Type | Behaviour |
|---|---|---|
| `targetNode` (getter) | `Node \| null` | `event.target`. |
| `win` (getter) | `Window` | `event.view`, falling back to the realm's `window` (synthetic events without a `view`). |
| `doc` (getter) | `Document` | `event.win.document`. |
| `instanceOf` | `(type: Constructor) => boolean` | `this instanceof type`, or an instance of the same-named constructor on `event.view` when that is a different function. |
| `Event.prototype.constructorWin` | `Window` | (verified: T) Declared in the 1.16.0 typings only; **absent in 1.15.1** (verified: A, E, P). HakDoc should define it as a data property equal to the realm's `window`, mirroring `Node.prototype.constructorWin` (inferred). |
| `Touch.prototype.touchType` | `'stylus' \| 'direct'` | (verified: T) Declared, but **not provided by the extension script** (verified: E). It is a native WebKit property; Chromium does not have it (verified: P). The app only compares it to `'stylus'` (verified: A). HakDoc: do not polyfill. |

Relayed events (verified: A): events re-dispatched from a child window onto the main `window` (and focus/blur from a
controlled iframe onto its owner window) are fresh event objects of the same constructor that carry `isRelayed === true` and a copy of the original's `isSynthetic`;
their `target`/`currentTarget` read through to the original event and `preventDefault`/`stopPropagation`/
`stopImmediatePropagation` are forwarded to it. Not relevant without popouts. `isSynthetic` is **not** popout-only: the
app's window-level `copy` handler dispatches its own `ClipboardEvent('copy')` on the focused element with
`isSynthetic = true` and ignores events that carry the flag, so a plugin `copy` listener can see such events in the main
window too (verified: A).

## 9. Global functions and values

(verified: E, P) All are S3 properties of `window`.

| Name | Signature | Behaviour | Notes |
|---|---|---|---|
| `ready` | `(fn: () => any) => void` | Calls `fn` synchronously when `document.readyState !== 'loading'`, otherwise on `DOMContentLoaded`. | |
| `sleep` | `(ms: number) => Promise<void>` | Resolves (with `undefined`) after `window.setTimeout(ms)`. | `window.sleep === sleep`. |
| `nextFrame` | `() => Promise<void>` | Resolves with `undefined` on the next `requestAnimationFrame`. | The timestamp is not passed through. |
| `activeWindow` | `Window` | Plain writable data property, initially `window`. | Reassigned by the app when a popout gains focus. |
| `activeDocument` | `Document` | Plain writable data property, initially `document`. | |
| `ajax` | `(options: AjaxOptions) => void` | XMLHttpRequest wrapper, see below. | |
| `ajaxPromise` | `(options: AjaxOptions) => Promise<any>` | Sets `options.success`/`options.error` (overwriting the caller's), calls `ajax`. Resolves with the response body; **rejects with the `XMLHttpRequest` object** (not an `Error`). | |
| `globalEnhance` | `() => void` | The installer itself. | Internal; plugins do not call it. |

`ajax(options)` contract (verified: E, P by intercepting XHR):

- `method` defaults to `'GET'`. `options.req` is set to the XHR **before** `open`. The request is always asynchronous.
- `headers`: each own key is sent with `setRequestHeader`, before any automatic `Content-Type`.
- `withCredentials`: `options.withCredentials || false`; additionally, when `data` is truthy and `withCredentials` was
  `undefined`, it becomes `true`.
- Body: truthy string -> sent verbatim, no `Content-Type` added; `ArrayBuffer` -> `Content-Type: application/octet-stream`;
  any other truthy value -> `JSON.stringify` with `Content-Type: application/json; charset=utf-8`; falsy `data`
  (including `''`) -> no body.
- Completion: status 200-399 -> `success(xhr.response, xhr)`; any other status -> `error(xhr.response, xhr)`; network
  failure -> `error(progressEvent, xhr)`. `responseType` is never set, so the response is a **string** (JSON is not parsed).

`ajax` is a plain browser XHR and is subject to CORS; it is unrelated to `requestUrl`.

## 10. Window-level objects provided by the app and its libraries

"Eager" = present before the app bundle evaluates (classic deferred scripts, order from `index.html`, verified: A; globals
confirmed by loading each script in headless Chrome, verified: P). "Mobile" column: the mobile entry point is not part of
the desktop bundle, so mobile presence is inferred from the shared bundle's Capacitor branches unless noted.

| Global | Provider / when | Desktop | Mobile | HakDoc |
|---|---|---|---|---|
| `app` | Assigned inside `ready(...)` by the app entry: `window.app = new App(...)` (verified: A). | yes | yes (inferred: same shared bundle; the public mobile-development page only shows `this.app` in the desktop console) | **Required.** Many plugins use bare `app`. Must be set before plugins load. |
| `moment` | Eager. Moment 2.30.1 with all locales bundled (138 registered). At bundle evaluation, when the UI language is not English, the app calls `moment.locale(<lower-cased language>)` with the remaps `zh` -> `zh-cn`, `cz` -> `cs`, `no` -> `nb`; for English it is left at the default (verified: A). | yes | yes (inferred) | **Required.** `import { moment } from 'obsidian'` is this same object: the module's export table maps `moment` to a variable initialised from `window.moment` at bundle evaluation (verified: A). |
| `i18next` | Eager library global used for the app's own strings. | yes | yes (inferred) | Optional. No acceptance-set plugin reads the global; Tasks bundles its own copy (verified: B). |
| `CodeMirror` | Eager. Legacy CodeMirror **5** (5.64.0) with overlay/markdown/addons, plus `initVimMode`. | yes | yes (inferred) | **Required (minimal mode registry), see 10.1.** Dataview and Templater dereference `window.CodeMirror` without a guard while loading (verified: B). |
| `CodeMirrorAdapter` | Set by `app.js`; CM6 Vim adapter, with `.Vim`. | yes | yes (inferred) | Optional. Kanban and Templater only reach it through `window.CodeMirrorAdapter?.Vim` (optional chaining; Templater additionally inside `try`) (verified: B). |
| `scrypt`, `TurndownService`, `OBSIDIAN_DEFAULT_I18N` | Eager library/internal globals. | yes | yes (inferred) | Not needed. |
| `DOMPurify` | Set by `app.js` at evaluation (verified: A). | yes | yes (inferred) | Provide (HakDoc needs a sanitizer anyway). |
| `Notice` | `window.Notice` is the `Notice` class (verified: A). | yes | yes (inferred) | Provide; it is the same binding the module exports as `Notice` (verified: A — export table). |
| `request`, `requestUrl` | `window.request` / `window.requestUrl` set by `app.js` (verified: A). | yes | yes (inferred) | Provide; they are the same bindings the module exports (verified: A — export table; section 11). |
| `Prism` | Lazy: loaded by `loadPrism()`; `Prism.manual = true` is set before the library loads (verified: A). Prism 1.30.0. | lazy | lazy | Provide via `loadPrism()`. |
| `MathJax` | Lazy: `loadMathJax()` defines a `window.MathJax` config then loads the library (verified: A). | lazy | lazy | Provide via `loadMathJax()`. |
| `mermaid` | Lazy: `loadMermaid()` assigns `window.mermaid` only when it is `null`/`undefined` (an existing value is kept) and resolves with the facade. In 1.15.1 the facade has `initialize(config)`, async `render(id, text)` resolving to `{ svg, diagramType, bindFunctions }`, `parse(text, { suppressErrors? })` resolving to `{ diagramType }` (or `false` when suppressed), and `mermaidAPI` with `getConfig`, `setConfig`, `render(id, text, cb?)`. It is backed by the bundled Pele renderer, not by Mermaid itself (verified: A). | lazy | lazy | Provide via `loadMermaid()`. |
| `pele` | Lazy: classic-script global of the Pele library, defined when `loadMermaid()` has loaded it (verified: A — the facade calls bare `pele.render` / `pele.parse`; the 1.16.0 typings tell new code to use `window.pele`, verified: T). | lazy | lazy | Out of scope unless HakDoc adopts the same renderer; if it does, expose it under this name. |
| `pdfjsLib`, `pdfjsViewer` | Lazy: `loadPdfJs()` (verified: A). After loading, both window properties are locked: re-defined as accessors whose setter does nothing. | lazy | lazy | Out of scope for v2 unless a plugin needs it. |
| `PIXI` | Lazy: `loadPixi()` (module export since 1.15.0, verified: T, A); used by the graph view. | lazy | lazy | Not needed. |
| `require`, `electron`, `electronWindow`, `frameDom`, `titlebarStyle` | Electron renderer / set by `app.js` from `window.require` (verified: A). | yes | **no** | **Must stay undefined.** Plugins feature-detect on them (for example Templater's user-script loader tests `window.require` first, verified: B). |
| `process` | Node global of the Electron renderer. The bundle's OS detection reads `process.platform` when `typeof process` is not `'undefined'` (verified: A). | yes | **no** (verified: B — Copilot's bundle header states that the mobile WebView has no `process` global and that reading it at module scope kills a plugin there) | **Leave undefined by default; open point.** The app and most plugins feature-detect with `typeof process`. Copilot 4.2.0 declares its own function-scoped `process` stand-in at the top of its bundle when `globalThis.process` is missing; this stays local only because plugin source is evaluated inside a function wrapper taking `(require, module, exports)` (verified: A), which HakDoc's loader must preserve so the stand-in never becomes `window.process`. Calendar 2.0.0's bundled popover library reads `process.env.NODE_ENV` without a guard when a popover is created (not at load) (verified: B). See section 16. |
| `Buffer` | Node global of the Electron renderer. | yes | no (inferred, by analogy with `process`) | **Leave undefined by default; open point.** No acceptance-set plugin touches it while loading (verified: B). Lazy uses: Dataview and Kanban only inside a bundled parser library's binary helpers (unused paths, the type test is behind `typeof Buffer`); Voice guards two uses and has one unguarded use inside a single speech-provider method; Copilot has about 40 uses, all in lazily initialised code (section 16). |
| `Capacitor` | Native bridge; the bundle tests `window.Capacitor` and its platform to decide "mobile app" (verified: A). | no | yes | **Must stay undefined** (HakDoc is neither). |
| `FS`, `OBS_ACT`, `OBS_OPEN_FILE`, `OBS_QUICK_ACTION*`, `handleCli`, `cliQueue`, `selectLanguageFileLocation`, `cleanUpStartupSnapshot` | Internal plumbing (verified: A). | - | - | Not needed. |

The lazy libraries are loaded by appending a `<script>` element to `document.body`; each `load*()` export is idempotent
(a failed load may be retried). `loadPrism`, `loadPdfJs`, `loadPixi` resolve with their global, `loadMermaid` with the
facade, and `loadMathJax` with nothing (`Promise<void>`) (verified: A, T).

Other environment changes the app makes (verified: A):

- `ServiceWorkerContainer.prototype.register` is replaced by a function that never resolves (HakDoc is a PWA and must
  **not** copy this).
- On desktop `navigator.clipboard` is wrapped so that `readText`/`writeText` go through the native clipboard and follow
  `activeWindow`; `window.open` is wrapped on desktop.
- `window.history.back`, `.forward` and `.go` are replaced on the main window at bundle evaluation (all platforms) by
  functions that call `onHistoryBack` / `onHistoryForward` on the top entry of an app-internal per-window stack and do
  **not** navigate; with an empty stack they do nothing. (That the stack holds dismissible layers such as modals,
  lightboxes and mobile sheets is inferred from a few call sites.) HakDoc: optional, but do not let a plugin's
  `history.back()` unload the PWA.
- `localStorage` key `language` holds the UI language code and is what `getLanguage()` returns; when the key is absent
  the language is derived from `navigator.language` (exact tag, then primary subtag, else `en`), and the key is removed
  again when the user picks English on an English system. Calendar, Kanban and Style Settings read this key directly
  (verified: B), so HakDoc must maintain it under the same name.

No further prototype augmentation of built-ins exists in `app.js` beyond the extension script and the
`ServiceWorkerContainer` override above (verified: A — searched for `<Builtin>.prototype.x =` and `Object.defineProperty`
on built-ins and on `window`/`navigator`/`document`/`history`; the only other hit is the `navigator.clipboard` accessor).

### 10.1 Minimum `window.CodeMirror` surface

Upstream `window.CodeMirror` is the complete CodeMirror 5 library. HakDoc does not need the editor, but two
acceptance-set plugins use its **mode registry** before or during `onload` (verified: B):

| Plugin | When | What it touches |
|---|---|---|
| Templater 2.27.0 | **Module evaluation** (two top-level wrappers receive `window.CodeMirror`) | calls `defineMode`, `registerHelper`, `defineMIME` (11 times); assigns a new property `customOverlayMode` on the object. Without the global, evaluating `main.js` throws before `onload`. |
| Templater 2.27.0 | `onload` (editor setup) | always: `getMode({}, <its own mode name>)`, whose result is handed to `StreamLanguage.define` from `@codemirror/language`. Only when its syntax-highlighting setting applies to the platform (`Platform.isDesktopApp`, or `Platform.isMobile` with the mobile setting): `getMode({}, 'javascript')` and a check of the result's `name` against `'null'`, `customOverlayMode`, `defineMode`, `startState`, `getMode(config, 'hypermd')`. |
| Dataview 0.5.68 | `onload` | `defineMode(<dataviewjs keyword>, factory)`; the factory calls `getMode(config, 'javascript')`. On unload it re-defines the mode to resolve to `'null'`. |

Required members, with CodeMirror 5's public semantics (MIT-licensed, documented at https://codemirror.net/5/doc/manual.html):

- `defineMode(name, factory)` — registers `factory(config, modeSpec)`.
- `getMode(config, spec)` — `spec` is a name, a MIME type or `{ name, ... }`; resolves through `defineMIME` entries, calls
  the factory and returns the mode object with its `name` set. An unknown name must return the **null mode**: an object
  whose `name` is `'null'` and whose `token(stream)` consumes the rest of the line. Never return `undefined`.
- `defineMIME(mime, spec)`, `registerHelper(type, name, value)`.
- `startState(mode, a1?, a2?)`, `copyState(mode, state)`.
- `Pass`, `StringStream`, and the `modes` / `mimeModes` tables.
- The object must be extensible (plugins add properties to it).

Mode names that exist upstream: `xml`, `htmlmixed`, `yaml`, `markdown` (eager script) and `hypermd` (defined by the app
bundle) are always present; `javascript` and more than 100 further language modes come from a separate modes script that
the app loads lazily, so `getMode(config, 'javascript')` can legitimately yield the null mode early on (verified: A).
HakDoc may ship only the null mode at first: both plugins then load, with their CM5-based highlighting inactive.

## 11. `request` and `requestUrl`

(verified: A, T)

- `requestUrl(param: RequestUrlParam | string): RequestUrlResponsePromise` — a string argument means `{ url }`. Returns a
  promise of `{ status, headers, arrayBuffer, json, text }` where `json` and `text` are **lazy getters** that decode the
  `arrayBuffer` as UTF-8 on each access (`json` throws on invalid JSON at access time). The returned promise object itself
  also has `arrayBuffer`, `json`, `text` accessor properties (own, non-enumerable), each returning a promise of the
  corresponding field.
- A status >= 400 rejects, unless `param.throw` is set to a falsy value other than `null`/`undefined` (the flag defaults
  to `true` only when it is nullish). The rejection is an instance of an `Error` subclass whose message is
  `"Request failed, status <n>"` and which carries `status` and `headers` properties.
- `request(param | string): Promise<string>` is exactly `(await <the same core request>).text`; it shares all behaviour
  including the throw rule.
- Transport, in priority order: native bridge request on mobile (an `ArrayBuffer` body is sent base64-encoded with a
  binary flag, and the response body comes back base64); main-process IPC on desktop when `window.electron` exists;
  otherwise a plain `fetch` fallback that sends only `method`, `body` and a `Content-Type` header taken from
  `contentType` — **`headers` is ignored in that fallback path** — and yields lower-cased response header names
  (standard `Headers` iteration).
- HakDoc: implement against the server proxy (design doc: "requestUrl vekili") with the desktop semantics — honour
  `headers`, `contentType`, `method`, `body` (string or ArrayBuffer), no CORS — and keep the lazy getters and the error
  shape. `window.request`/`window.requestUrl` must be the same functions the `obsidian` module exports; upstream they
  are the same bindings (verified: A — the module's export table and the two window assignments name the same
  functions).

## 12. Platform flags, `<body>` classes and root containers

### 12.1 Platform detection

(verified: A) The `Platform` export is one mutable object. Its initial literal, before any entry point runs:

| Field | Initial value |
|---|---|
| `isDesktop`, `isMobile`, `isDesktopApp`, `isMobileApp`, `isIosApp`, `isAndroidApp`, `isPhone`, `isTablet` | all `false` (data properties, set later by the entry point) |
| `isMacOS`, `isWin`, `isLinux`, `isSafari` | computed once at bundle evaluation (rules below) |
| `resourcePathPrefix` | `'file:///'`; the desktop app replaces it with its `app://<id>/` prefix |
| `canExportPdf` (getter) | `isDesktopApp \|\| isMobileApp` |
| `canPopoutWindow`, `canOpenExternalFiles` (getters) | `isDesktopApp && isDesktop` |
| `canStackTabs`, `canSplit`, `canDisplayRibbon` (getters) | `!isPhone` |
| `canPinSidebar` (getter) | `isMobile && !isPhone` |
| `canUseSystemTrash` (getter) | `!isAndroidApp` |
| `supportsIndexedDb` | `!!window.indexedDB` |
| `mobileSoftKeyboardVisible`, `hasPhysicalKeyboard`, `hasHaptics` | `false` |
| `version`, `build`, `manufacturer`, `model`, `osName`, `osVersion`, `deviceName` | `''` |

Everything below `resourcePathPrefix` is undeclared in the typings. The `can*` members are live getters derived from the
flags, so HakDoc gets them right for free if it implements them the same way.

- OS: when `typeof process` is not `'undefined'`, from `process.platform` only (`win32`, `darwin`, `linux`; any other
  non-empty value yields "unknown" **without** falling back to the user agent). Otherwise from case-sensitive
  `navigator.userAgent` substring tests in this order: contains `Win` -> Windows; contains `Mac` -> macOS; contains
  `X11` or `Linux` -> Linux; else unknown. iOS user agents contain `Mac`, so `isMacOS` is `true` on iPhone/iPad
  (verified: T comment); Android user agents contain `Linux`, so `isLinux` is `true` there (inferred from the rule).
- `isSafari`: the lower-cased user agent contains `safari` with neither `chrome` nor `android` anywhere before it.
- Desktop entry sets `isDesktopApp = isDesktop = true` and `hasPhysicalKeyboard = true`. Mobile emulation (localStorage
  key `EmulateMobile`, toggled by `app.emulateMobile(bool)` + reload, applied in the App constructor) flips
  `isMobile = true`, `isDesktop = false`, `isIosApp = isMacOS`, `hasPhysicalKeyboard = false` while leaving
  `isDesktopApp` true and `isMobileApp`/`isAndroidApp` false.
- The App instance copies the flag to `app.isMobile` in its constructor (verified: A).
- `apiVersion` (module export) defaults to the string `'1.15.1'` in this bundle; on desktop it is overwritten with the
  version the main process reports. `requireApiVersion(v)` compares against the same variable (verified: A).
- `isPhone`/`isTablet`: only evaluated in mobile mode; tablet iff the media query
  `(min-width: 600px) and (min-height: 600px)` matches, phone otherwise; re-evaluated on change (debounced) but frozen
  while the soft keyboard is visible.
- `isPhone`/`isTablet` are re-evaluated with a 10 ms debounce and also toggle the `is-phone` / `is-tablet` body classes.
- In upstream, `isDesktop === true` never occurs with `isDesktopApp === false`. HakDoc in a desktop browser is exactly that
  new combination; see Risks (section 16 lists what the acceptance-set plugins gate on each flag).

### 12.2 `<body>` classes

No classes are ever put on `<html>`; it only receives a `lang` attribute and an inline `font-size` (verified: A).

| Class | Set by / when | HakDoc |
|---|---|---|
| `theme-dark` / `theme-light` | Static HTML ships `theme-dark` on `<body>`. During init, after the vault config is read, the theme updater makes exactly one of the two present: config `theme` = `system` (**the default**) -> `prefers-color-scheme`; `obsidian` -> dark; **any other value** (normally `moonstone`) -> light. Re-run on config change and on OS scheme change while `system`. Fires workspace event `css-change` when the class changed. `app.isDarkMode()` is `body.hasClass('theme-dark')`; `app.getTheme()` maps that back to `'obsidian'` / `'moonstone'`. (verified: A) | Required. |
| `mod-macos` / `mod-windows` / `mod-linux` | At bundle evaluation, from the OS detection above; none when unknown. Also applied in popouts. (verified: A) | Required (themes key on them). On iOS use `mod-macos` to match upstream. |
| `mod-rtl` | At bundle evaluation and per extra window: present when the UI language is right-to-left; the same routine sets `<html lang>`. (verified: A) | Set `lang`; `mod-rtl` if RTL UI is ever supported. |
| `obsidian-app` | App constructor. (verified: A) | Add (third-party CSS may key on it). |
| `is-mobile` | App constructor, when `Platform.isMobile`. (verified: A) | Per Platform decision. |
| `emulate-mobile` | App constructor, desktop mobile-emulation only. (verified: A) | Not needed. |
| `is-phone` / `is-tablet` | Mobile mode only, from the 600 px media query; live-updated. Absent on desktop. (verified: A) | Same rule when in mobile mode. |
| `is-ios` / `is-android` | Set by the mobile entry point, which is not in the desktop bundle. (inferred — `body.is-ios` and `body.is-android` selectors exist, verified: C) | Set `is-ios` on iOS Safari when in mobile mode; `is-android` likewise. |
| `styled-scrollbars` | App constructor, whenever `Platform.isMacOS` is false. (verified: A) | Same rule. |
| `is-focused` | Present while the window has focus; evaluated once at boot and on `focus`/`blur` (desktop uses the native window focus state). (verified: A) | Toggle from `document.hasFocus()` on `focus`/`blur`. |
| `show-inline-title` | From config `showInlineTitle` (default `true`), at init and on change. (verified: A) | Required; present by default. |
| `show-view-header` | From config `showViewHeader` (default `true`). (verified: A) | Required; present by default. |
| `show-ribbon` | From config `showRibbon` (default `true`). (verified: A) | Required; present by default. |
| `is-floating-nav` | From config `floatingNavigation` (default `true`), toggled on **every** platform, so a default desktop body carries it (verified: A, S; that it only has a visible effect on the mobile navigation bar is inferred from the name). | Set from the same config key on all platforms; present by default. |
| `auto-full-screen` | From config `autoFullScreen` (default `true`), toggled on every platform; present on a default desktop body. (verified: A, S) | Same; present by default. |
| `is-frameless`, `is-hidden-frameless`, `is-fullscreen`, `is-maximized`, `mod-system-rtl`, `is-translucent`, `is-popout-window`, `is-popout-modal` | Electron window chrome and popouts only. (verified: A) | Never set. |
| `in-progress` | While the global progress bar is attached to `<body>`. (verified: A) | Optional. |
| `is-grabbing` | During drag operations (set/cleared by many drag handlers; tooltips are suppressed while present). (verified: A) | Set during HakDoc drags. |
| `hide-cursor`, `is-hidden-nav`, `mod-toolbar-open`, `is-screenshotting`, `keyboard-animating` | Transient mobile/gesture states. (verified: A; `keyboard-animating` only verified: C) | As needed. |
| `css-settings-manager` | **Not an app class.** Added to `<body>` by the Style Settings plugin in `onload`, removed in `onunload` (verified: D — https://github.com/mgmeyers/obsidian-style-settings `src/main.ts`). | Nothing to do; body must simply be freely mutable by plugins. |
| `native-scrollbars` | Not present anywhere in the 1.15.1 `app.js` or `app.css` (verified: A, C). | Ignore. |

Config values are read with fall-back to built-in defaults, so a vault with no config files gets every default above
(verified: A). The relevant keys are split over two files in the config folder: `theme`, `accentColor`, `cssTheme`,
`showViewHeader`, `showRibbon`, `floatingNavigation`, `autoFullScreen`, the three font-family keys and `baseFontSize`
are written to `appearance.json`; `showInlineTitle` and `tabSize` to `app.json` (verified: A).

Reference: the complete class list of a default 1.15.1 desktop window on macOS, in DOM order (verified: S) —
`theme-dark mod-macos is-frameless is-hidden-frameless is-focused obsidian-app show-inline-title is-floating-nav
auto-full-screen show-ribbon show-view-header`. Remove the two Electron frame classes and that is the class list HakDoc
should produce for a default vault in a focused macOS browser tab with the dark scheme (plus `styled-scrollbars` on
non-Mac platforms and the mobile classes when in mobile mode).

Inline custom properties the app writes on `<body>` (verified: A): `--font-interface-override`, `--font-text-override`,
`--font-print-override`, `--font-monospace-override`, `--font-text-size`, `--indent-size`, `--accent-h`, `--accent-s`,
`--accent-l`, `--text-on-accent` (accent only when an accent colour is configured), `--zoom-factor` (desktop).
With default config only `--font-text-size: 16px` and `--indent-size: 4` are present (plus `--zoom-factor: 1` on
desktop): the font overrides are set from empty strings, which leaves no declaration (verified: A, S).
`--font-text-size` is the base font size in px — a per-device value kept in `localStorage`, seeded from config
`baseFontSize`, default 16, clamped to 10..30; `--indent-size` is config `tabSize` (default 4) as a bare number.
`<html>` gets an inline `font-size` that is a `calc()` of that base size times `var(--preferred-text-scale, 1)`.
Font-family and font-size updates fire the workspace `css-change` event unconditionally; the theme update fires it
only when a class actually changed; the tab-size update does not fire it.

### 12.3 Root containers

(verified: A)

```
body
  .titlebar                      (desktop frameless only; first child)
  .app-container
    .horizontal-main-container
      .workspace
    .status-bar
```

- `app.dom` holds these as `appContainerEl`, `horizontalMainContainerEl`, `workspaceEl`, `statusBarEl`.
- `.app-container` carries `no-transition` during boot (from just after the vault config is read until 500 ms after the
  layout has finished loading), for 200 ms around a theme switch, and while a sidebar is being resized. It also gets
  `mod-loading` during the mobile fast-start path.
- A delegated tooltip handler is installed on `body` for `[aria-label]` (via `body.on('pointerover' | 'pointerout', ...)`),
  so any element with `aria-label` gets a tooltip without plugin code. The handler honours the attributes
  `data-tooltip-position`, `data-tooltip-delay`, `data-tooltip-classes` and `data-tooltip-gap`, and shows nothing while
  `body` has `is-grabbing` or when the element's computed `--no-tooltip` is `true`.
- The clipboard fallback helpers and at least one full-screen overlay attach to `activeDocument.body`; the progress bar
  and menus use the document of the element/event they were created for. With a single window all of these are
  `document.body` (verified: A for the clipboard helpers and progress bar; the rest inferred from call-site patterns).

### 12.4 Boot order (desktop)

(verified: A)

1. `index.html`: `<body class="theme-dark">`; deferred classic scripts in order — CodeMirror 5 and addons, Moment, i18next,
   scrypt, Turndown, the extension script, default translations; on `DOMContentLoaded` the app bundle is injected.
2. Bundle evaluation (top level): UI language resolution and `moment.locale`, `DOMPurify`, the `history` override,
   Electron handles, `request`/`requestUrl`, `Notice`, `CodeMirrorAdapter` and the `hypermd` CM5 mode, then at the very
   end: OS class, `mod-rtl` + `<html lang>`, body tooltip delegation, global scroll/touch trackers.
3. Entry point: platform flags, wait for language, window chrome classes, `is-focused`, then
   `ready(() => window.app = new App(...))`.
4. App constructor: `obsidian-app`, `emulate-mobile`/`is-mobile`, `styled-scrollbars`; then it starts the async init
   without awaiting it, so `window.app` is assigned while init is still running.
5. Async init, in this order:
   1. vault config is read; `.app-container` gets `no-transition`;
   2. workspace object and managers are constructed (file manager, status bar, metadata cache, core-plugin and
      community-plugin managers, settings);
   3. accent colour, theme class, font families, font size, tab size are applied;
   4. theme + snippet CSS loading **starts** (it is not awaited on desktop; a `css-change` event fires when it is done);
   5. config-driven classes, in this order: `show-inline-title`, `is-floating-nav`, `auto-full-screen`, `show-ribbon`,
      `show-view-header`;
   6. property types, secret storage, hotkeys are loaded and the built-in commands registered;
   7. core plugins are loaded and enabled (awaited);
   8. **community plugins are initialised (awaited): each enabled plugin's `onload` runs here** — one plugin at a
      time, in the order of the enabled-plugins list, each fully awaited (instantiate, `onload`, then its stylesheet)
      before the next starts; a plugin still loading after 3 s only triggers a "taking long" notice, it is not aborted;
   9. only then: the vault file index is loaded, the metadata cache is initialised, the workspace layout is loaded and
      the opening behaviour runs; 500 ms later `no-transition` is removed.

So by the time a community plugin's `onload` runs, every global in sections 3-11 exists, `window.app` is set, and the body
classes above are final. What is **not** ready yet at that point (verified: A): the vault's file index, the metadata
cache, and the workspace layout (hence the public guidance to defer such work to `workspace.onLayoutReady`), and
possibly the theme/snippet stylesheet. The plugin-loader spec owns the details of step 8; the ordering is recorded here
because it bounds what "in place before `onload`" means for this document.

## 13. Popout windows and `activeDocument`

(verified: A, P) Upstream model, for reference:

- A popout is a same-origin `about:blank` child window. The app evaluates the extension installer in it, gives it a
  `<base href>`, sets `childWindow.app = app`, and builds `body > .app-container > .horizontal-main-container > .workspace`
  inside it.
- Stylesheets: every `<style>` / CSS `<link>` in the main `<head>` is cloned into the child and kept in sync by a
  `MutationObserver`. Body classes and inline `--*` properties of the main body are mirrored, except the per-window state
  classes `is-frameless`, `is-focused`, `is-fullscreen` and the properties `--zoom-factor`, `--keyboard-height`; the
  child body additionally gets `is-popout-window`, and the child `<html>` gets the main body's computed font size.
- `activeWindow` / `activeDocument` are set to a child on that child's `focus` event, set back to the main window on the
  main window's `focus` event (desktop app only) and when the active child closes.
- A fixed list of event types is re-dispatched from the child onto the main `window` (capture phase):
  `fullscreenchange`, `click`, `contextmenu`, `auxclick`, `keydown`, `keyup`, `mousedown`, `mouseup`, `mousemove`,
  `copy`, `paste`, `cut`, `drag`, `dragstart`, `dragover`, `dragend`, `dragenter`, `dragleave`, `drop`, and the app's own
  `open-url`.
- Inside the child realm, `activeWindow`/`activeDocument` are that realm's own initial values (the child itself); plugin
  code runs in the main realm and sees the main realm's variables.
- Nodes keep the constructors of the realm that created them. Hence `instanceOf`, `doc`, `win`, `constructorWin`:
  a main-realm element moved into a child document has `el.win === child`, `el.constructorWin === main`,
  `el instanceof child.HTMLElement === false`, `el.instanceOf(child.HTMLElement) === true`.

HakDoc: `Platform.canPopoutWindow` is `false` (it requires the desktop app), so plugins that respect it never open
popouts. Keep `activeWindow`/`activeDocument` constant, keep the helpers, and never fire `window-open`/`window-close`.
If HakDoc ever renders plugin UI inside a same-origin iframe, run `installGlobals` on that iframe's window.

## 14. Typings versus the 1.15.1 bundle

| Item | Typings 1.16.0 | Bundle 1.15.1 | HakDoc |
|---|---|---|---|
| `Event.prototype.constructorWin` | declared | absent | implement |
| `Node.instanceOf`, `UIEvent.instanceOf` | declared, marked deprecated since 1.16 | present | implement |
| `Array.prototype.findLastIndex` | declared | native only | rely on native |
| `Touch.touchType` | declared | native WebKit only | nothing |
| `createSvg` with a space-separated `cls` string | documented as allowed | throws | accept (split on whitespace) |
| `DomElementInfo.text` | `string \| DocumentFragment` | also accepts any `Node` | accept Node |
| `DomElementInfo` `on*` function keys | not declared | present | implement |
| `HTMLElement.addEventListeners(map)` | not declared | present | implement |
| `toggleClass(classes, value)` | `value: boolean` required | omitted `value` removes | match bundle |
| `Array.prototype.remove` | `void` (note about a former `this` return) | returns `undefined` | return `undefined` |
| `findAll`/`findAllSelf` on `Element` | typed `HTMLElement[]` | returns whatever matches (may be SVG) | match bundle |
| `window.globalEnhance`, `TouchEvent`/`ResizeObserver`/`matchMedia`/`URL.parse` shims | not declared | present | shims optional; expose an equivalent installer |
| `window.pele` | named in the `loadMermaid` comment as the API for new code | lazy global `pele` already present | out of scope (section 10) |
| `window.CodeMirror` (CM5) | not declared | present, eager | minimal mode registry required (section 10.1) |
| `Platform` members beyond `resourcePathPrefix` | not declared | present (section 12.1) | implement the `can*` getters |

## 15. Test vectors

Recorded from the real extension script in headless Chrome (verified: P). Use as unit tests for `installGlobals`.

Language level

- `Object.isEmpty(null) === true`; `Object.isEmpty([1]) === false`; `Object.isEmpty(Object.create({a:1})) === true`
- `Object.each({a:1,b:2,c:3}, (v,k) => k === 'b' ? false : undefined)` returns `false` after visiting `a`, `b`
- `Object.each({a:1}, () => 0) === true`
- `Array.combine([[1,2],[],[3]])` -> `[1,2,3]`
- `[].first() === undefined`; `[1,2,3].last() === 3`
- `Array.prototype.contains === Array.prototype.includes`; `String.prototype.contains === String.prototype.includes`
- `a = [1,2,1,3]; a.remove(1)` returns `undefined`, `a` is `[2,3]`
- `[3,1,3,2,1].unique()` -> `[3,1,2]` (new array)
- `for (k in [1])` yields only `"0"`
- `Math.clamp(5,0,3) === 3`; `Math.clamp(5,3,0) === 0`; `Math.clamp(-5,3,0) === 0`
- `'{0} {2} {0}'.format('a') === 'a {2} a'`; `'{0}'.format(null) === 'null'`; `'{0}'.format() === '{0}'`
- `Number.isNumber(NaN) === true`; `Number.isNumber('1') === false`; `String.isString(new String('a')) === true`

Factories

- `createEl('p','a b').outerHTML === '<p class="a b"></p>'`
- `createEl('p',{cls:[]}).outerHTML === '<p class=""></p>'`; `createEl('p',{cls:''})` -> `<p></p>`
- `createEl('p',{text:'<b>x</b>'})` -> text is escaped; `createEl('p',{text:0})` -> `<p></p>`; `{text:5}` -> `<p>5</p>`
- `createEl('p',{attr:{'data-a':1,b:true,c:false,d:null,f:undefined}})` -> `data-a="1" b="true" c="false" f="undefined"`, no `d`
- `createEl('p',{cls:'x',attr:{class:'y'}})` -> `class="y"`
- `createEl('p',{title:''})` -> `title=""`; `{title:null}` -> `title="null"`
- `createEl('textarea',{value:'v'}).value === ''`; `createEl('input',{value:'v'}).value === 'v'`; `createEl('option',{value:'v',text:'l'})` -> `<option value="v">l</option>`
- `createEl('button',{type:'submit'})` -> no `type` attribute; `createEl('style',{type:'text/css'})` -> has it
- `createEl('textarea',{placeholder:'p'})` -> no placeholder; `createEl('div',{href:'x'})` -> no href
- callback sees `el.parentNode === null` and already-applied `cls`/`text`
- `p.createSpan('a'); createEl('b',{parent:p,prepend:true})` -> `<b>` first
- `createEl('button',{onclick:f, onFoo:g})`: `click` calls `f`, event `Foo` calls `g`, event `foo` does not; `el.onclick === null`
- `o = {cls:'a'}; p.createEl('b', o)` -> afterwards `o.parent === p`; `p1.createEl('b',{parent:p2})` lands in `p1`
- `createSvg('circle',{cls:['a','b']})` -> `class="a b"`, namespace SVG; `createSvg('svg',{onclick:f})` registers nothing

Node / Element

- `insertAfter(n, null)` and `insertAfter(n, undefined)` both prepend; return value is `n`
- `setChildrenInPlace([c,a,d])` on `[a,b,c]` -> `[c,a,d]`, `b` detached
- `div.appendText(null)` -> text `null`
- `el.setText(fragment)` empties `el`, moves the fragment's children, leaves the fragment empty
- `el.setText(null)` -> `null`; `el.addClass('a b')` throws; `el.addClass(['a','b'])` -> class `a,b`
- `el.addClasses(null)` no-op; `el.removeClasses(null)` throws `TypeError`
- `el.toggleClass('a')` on an element with `a` -> removed; `toggleClass('a',1)` adds; `toggleClass(['x','y'],true)` adds both
- `el.setAttr('e', undefined)` -> `e="undefined"`; `setAttr('d', null)` removes
- `c.matchParent('.a', b)` is `null` when `.a` is above `b`; `c.matchParent('.b', b) === b`
- `hide()` on inline `display:flex` -> `display:none` + `data-display="flex"`; `show()` -> `flex`, attribute removed
- `show()` on a stylesheet-hidden element leaves it hidden
- `toggle()` with no argument hides; `toggleVisibility()` with no argument sets `visibility:hidden`
- 100x50 content box with padding `5px 10px`: `innerWidth === 100`, `innerHeight === 50`
- `setCssStyles({'--x':'1'})` sets nothing; `setCssProps({fontSize:'20px'})` sets nothing; `setCssProps({'--x':null})` removes `--x`
- `document.find === undefined`; `fragment.findAllSelf === undefined`; `svg.show === undefined`; `svg.setCssProps` is a function

Events

- `p.on('click','.item',l)`: click on a descendant of `.item` calls `l` once with `this === p`, 2 arguments, second is `.item`
- nested `.m > .m`, click inner -> one call with the inner element
- host itself matching the selector -> called with the host
- ancestor of the host matching the selector -> not called
- `on` twice + one `off` -> both removed, `_EVENTS.click.length === 0`
- `off` with a different-but-equal options object -> not removed
- `{once:true}` + first click on a non-matching child -> listener never called afterwards
- `onClickEvent(l)`: `click` and `auxclick` call `l`, `contextmenu` does not
- `el.trigger('click')` -> plain `Event`, bubbles, not cancelable, not a `MouseEvent`
- real click: `e.targetNode === e.target`, `e.win === window`, `e.doc === document`, `e.instanceOf(MouseEvent)`
- `new MouseEvent('click').win === window`; `new Event('x').win === undefined`; `new CustomEvent('x').targetNode === undefined`

Globals

- `await sleep(30)` resolves `undefined`; `await nextFrame()` resolves `undefined`; `ready(f)` after load calls `f` synchronously
- `ajax({url, method:'POST', data:{a:1}, headers:{'X-A':'b'}})` -> headers `X-A`, then `Content-Type: application/json; charset=utf-8`; body `{"a":1}`; `withCredentials === true`
- `ajax({url, method:'POST', data:'raw', withCredentials:false})` -> no `Content-Type`, `withCredentials === false`
- `ajax({url, method:'POST', data:''})` -> no body, `withCredentials === false`
- `ajaxPromise` of a JSON resource resolves with the **string**; on network failure rejects with the XHR (`status === 0`)

## 16. Risks and open points

- The mobile entry point was not available: which code sets `is-ios` / `is-android`, `Platform.isMobileApp`,
  `isIosApp`, `isAndroidApp`, and whether mobile adds further body classes, is inferred from CSS selectors and the shared
  bundle only.
- `isShown`, `innerWidth`/`innerHeight` and `onNodeInserted` were measured in Chromium only. iOS Safari is HakDoc's most
  important non-Chromium target and should be spot-checked (especially `offsetParent` for fixed elements and
  `animationstart` on re-insertion).
- Under jsdom the extension layer loads and delegation, `trigger`, the event getters and `getCssPropertyValue` work, but
  `isShown()` is always `false` and `innerWidth` is `0` (no layout) (verified: P with jsdom 31). Because `onNodeInserted`
  requires `isShown()`, its callbacks can never run there. Tests of those helpers need a real browser.
- Platform flags for a browser-hosted desktop session are an architecture decision this document does not settle:
  upstream never combines `isDesktop: true` with `isDesktopApp: false`. Evidence to weigh, from the acceptance-set
  bundles (verified: B):

  | Plugin | Flag | What it gates |
  |---|---|---|
  | Templater 2.27.0 | `Platform.isDesktop` | A constructor reached from `onload` (plugin -> templater -> functions generator -> user functions -> system-command functions) calls `require('util')` and `require('child_process')` when the flag is true. With `isDesktop: true` and no Node, Templater's `onload` fails unless the plugin `require` returns stand-ins for those two modules. |
  | Templater 2.27.0 | `Platform.isDesktop` | Enter-key behaviour of its multi-line prompt (harmless). |
  | Templater 2.27.0 | `Platform.isDesktopApp` / `Platform.isMobile` | Which of its two syntax-highlighting settings applies; `Platform.isMobile` also decides whether it asks the adapter for a base path. |
  | Kanban 2.0.51 | `Platform.isDesktopApp` | Access to the Electron clipboard through `win.require('electron')` (safe when false). Uses `Platform.isMobile`, `isPhone`, `isTablet` for layout. |
  | Copilot 4.2.0 | `Platform.isDesktopApp && !Platform.isMobile` | A single helper with this test guards its access to Node built-in modules; when it is false the accessor throws a descriptive "unavailable" error instead of calling `require` (safe when `isDesktopApp` is false). Its other uses of `Platform.isMobile` (17), `isMacOS`, `isIosApp`, `isWin` were not traced individually. |
  | Dataview 0.5.68 | `Platform.isMacOS` | Modifier-key choice only. |

  So `isDesktopApp: false` is safe for this set, while `isDesktop: true` is not safe for Templater as released.
- `process` is undefined on upstream mobile and defined on upstream desktop. Leaving it undefined matches the mobile
  contract and keeps `typeof process` feature tests honest, but Calendar 2.0.0's bundled popover library reads
  `process.env.NODE_ENV` unguarded inside its popover-creation functions (verified: B). That code is not on the `onload`
  path; it runs when a hover popover is built, which upstream mobile rarely does and a HakDoc desktop browser will.
  Options for the loader spec to decide: accept the error, or give plugin code a module-scoped `process` stand-in
  without defining `window.process`.
- Copilot 4.2.0 contains many `require()` calls for Node built-ins and about 40 `Buffer` uses, all inside lazily
  initialised module wrappers. A static reachability approximation over those wrappers (following only initialiser
  calls that are not nested in another function; about 1,500 of 2,000 wrappers run at load) found that load-time code
  requires only `obsidian`, `@codemirror/state` and `@codemirror/view`, reads `process.platform` once (served by its own
  stand-in) and never touches `Buffer`; its many `globalThis.<name>` reads (`process`, `ReadableStream`, `Blob`, `Deno`,
  `navigator`, `fetch`, ...) are property lookups that yield `undefined` instead of throwing; the wrapper holding the Node requires and module-scope `Buffer` constants is not
  reached (verified: B, approximation — class static initialisers and indirect calls were not followed). The
  plugin-loader spec should confirm this by actually loading the plugin.
- `Buffer` is in the same position as `process`: defined on upstream desktop, presumably not on mobile. Leaving it
  undefined breaks nothing at load in the acceptance set; individual lazy code paths (one Voice speech provider,
  Copilot's desktop-only agent code) would throw when exercised.
- The second pass was static only: every claim tagged P rests on the first author's recorded probe output
  (`.research/globals/probe-result.json`, 187 named results), which was checked for presence but not re-run.

## Verification log

Independent second pass, 2026-12-23. Method: static only. `enhance.js` was read in full; `app.js`, `index.html`,
`app.css` and the `lib/` scripts of the 1.15.1 bundle were searched and read around each hit; the typings' single
`declare global` block was diffed against sections 3-9; the released `main.js` of each acceptance-set plugin was scanned
and parsed (not executed) to separate load-time code from lazy code. No Obsidian instance was started. Scratch scripts:
`.research/verify-globals/` (git-ignored). "E", "A", "C", "T", "B", "S" below are the evidence tags of section 1.

Status values: **confirmed** (primary evidence agrees), **corrected** (old -> new, document changed), **added** (missing
item, document extended), **unverifiable** (could not be checked statically; tag left as the first author set it).

### Extension script (sections 2-9, 15)

| # | Claim | Status | How checked |
|---|---|---|---|
| 1 | Define-if-falsy, non-enumerable style and its member list (S1) | confirmed | E: every member goes through the one define-if-falsy helper |
| 2 | Getter-only members (S2): `doc`, `win`, `innerWidth`, `innerHeight`, `targetNode`, event `win`/`doc` | confirmed | E |
| 3 | Assign-if-absent members (S4): `Object.hasOwn`, `Object.each`, `Array.combine`, `show`/`hide`/`toggle`/`toggleVisibility` | confirmed | E |
| 4 | Installer stored as `globalEnhance` on the main window only; re-evaluated from source text elsewhere | confirmed, **added**: also iframe-hosted editor, print window, export window | E, A (four call sites of the re-install helper) |
| 5 | `contains` on Array/String is the native `includes` function object | confirmed | E |
| 6 | `Array.prototype.remove`: strict equality, in place, returns `undefined` | confirmed | E |
| 7 | `Object.each` stops only on a strict `false` | confirmed | E |
| 8 | `String.prototype.format`: decimal placeholders, `undefined` arguments left verbatim | confirmed | E |
| 9 | `insertAfter`: falsy reference child means prepend; returns the inserted node | confirmed | E |
| 10 | `Node.instanceOf` tries `instanceof`, then the same-named constructor on `win`, then on `constructorWin` | confirmed | E |
| 11 | `doc`/`win` fallbacks to the realm globals; `constructorWin` is a plain prototype data property | confirmed | E |
| 12 | `node.createEl` overwrites `parent` on the caller's options object | confirmed | E |
| 13 | `addClasses(null)` is a no-op while `removeClasses(null)` throws | confirmed | E |
| 14 | `toggleClass` is add-or-remove by truthiness, not a flip | confirmed | E |
| 15 | `setAttr`: only `null` removes; everything else is stringified | confirmed | E |
| 16 | `matchParent` tests the element itself first and stops after `lastParent` | confirmed | E |
| 17 | `isActiveElement` walks `frameElement` up and ends by comparing with `activeWindow` | confirmed | E |
| 18 | `hide`/`show` and the `data-display` attribute | confirmed | E |
| 19 | `isShown` is `offsetParent` truthiness; `innerWidth`/`innerHeight` are scroll size minus computed padding | confirmed (definitions); layout outcomes **unverifiable** statically | E; recorded probe output present |
| 20 | Which helpers exist on HTMLElement only, on SVGElement, on Document (`on`/`off` only), on DocumentFragment (`find`/`findAll`) | confirmed | E |
| 21 | `createEl` processing order | confirmed; summary **corrected**: "13-step, `on*` keys before callback" -> "14-step; option keys, callback, attach, then `on*` listeners" | E |
| 22 | `createSvg` reads only `cls`/`attr`/`parent`/`prepend`; a class string is added as one token | confirmed | E |
| 23 | `on`/`off`: `_EVENTS` shape, `this` is the host, innermost match, removal by identical triple, empty array left behind | confirmed | E |
| 24 | `onClickEvent` = `click` + `auxclick`; `trigger` dispatches a bubbling, non-cancelable plain event | confirmed, **added**: event is created from the realm document | E |
| 25 | `onNodeInserted`: marker class, `animationstart` filter (name, target, `isShown`), once-before-callback, external counter | confirmed (logic); firing behaviour **unverifiable** statically | E; recorded probe output present |
| 26 | `onWindowMigrated` built on `onNodeInserted`, compares `win` | confirmed | E |
| 27 | UIEvent `targetNode`/`win`/`doc` getters and `instanceOf` | confirmed | E |
| 28 | `Event.prototype.constructorWin` absent from 1.15.1 | confirmed | E, A (identifier occurs only on `Node.prototype`) |
| 29 | `ajax` defaults, header order, `withCredentials` rule, body encodings, 200-399 success range; `ajaxPromise` rejects with the XHR | confirmed | E |
| 30 | `sleep`, `nextFrame`, `ready`, `activeWindow`, `activeDocument` definitions | confirmed | E |
| 31 | Every member of the typings' `declare global` block is covered by sections 3-9 | confirmed (nothing missing) | T diffed against the doc |
| 32 | Summary said "three definition styles" | **corrected** -> four | section 2 itself |

### App bundle (sections 10-13)

| # | Claim | Status | How checked |
|---|---|---|---|
| 33 | Deferred script order in `index.html`; app bundle injected on `DOMContentLoaded` | confirmed | A |
| 34 | `window.app` assigned by the entry point inside `ready(...)` | confirmed | A (last statement of the bundle) |
| 35 | Module exports `moment`, `request`, `requestUrl`, `Notice` are the window objects | **corrected**: (inferred) -> (verified: A) | A: export table names the same bindings as the window assignments; `moment` is a variable initialised from `window.moment` |
| 36 | `requestUrl` error message, `status`/`headers` on the error, lazy `json`/`text`, promise-level getters, `request` = `.text` | confirmed | A |
| 37 | `requestUrl` throws "unless `throw === false`" | **corrected** -> the flag defaults to true only when nullish; any other falsy value disables throwing | A |
| 38 | `fetch` fallback ignores `headers`, sends only `Content-Type`; response header names lower-cased | confirmed | A |
| 39 | Extra `Platform` members list | confirmed, **added** initial values and getter formulas | A (object literal) |
| 40 | OS detection order from the user agent; `isSafari` rule | confirmed, **corrected** detail: with `process` present there is no user-agent fallback; tests are case-sensitive | A |
| 41 | `EmulateMobile` key and the flags it flips | confirmed, **added** `hasPhysicalKeyboard`, `isMobileApp` stays false | A |
| 42 | 600 px media query for phone/tablet, frozen while the soft keyboard is visible | confirmed, **added** 10 ms debounce | A |
| 43 | `obsidian-app`, `is-mobile`, `emulate-mobile`, `styled-scrollbars` set in the App constructor with the stated conditions | confirmed | A |
| 44 | Theme class: "`obsidian` -> dark, `moonstone` -> light, `system` -> media query" | **corrected** -> default is `system`; any value other than `obsidian`/`system` gives light | A (default config table and theme updater) |
| 45 | Config keys behind `show-inline-title`, `show-view-header`, `show-ribbon`, `is-floating-nav`, `auto-full-screen` | confirmed, **added** defaults (all `true`) and the app.json / appearance.json split | A |
| 46 | `is-floating-nav` "when mobile UI exists", `auto-full-screen` "optional" | **corrected** -> toggled on every platform and present on a default desktop body | A, S |
| 47 | `is-focused` from `document.hasFocus()` on `focus`/`blur` outside the desktop app | confirmed | A |
| 48 | `is-ios` / `is-android` are not set anywhere in the desktop bundle | confirmed (who sets them stays inferred) | A (zero hits), C (selectors present) |
| 49 | `native-scrollbars` absent everywhere; `keyboard-animating` only in CSS | confirmed | A, C |
| 50 | Inline custom properties written on `<body>`; `<html>` gets only `lang` and `font-size` | confirmed, **added** default values | A, S |
| 51 | Root container tree and the `app.dom` property names | confirmed | A |
| 52 | `no-transition` "while the theme is being switched" | **corrected** -> boot window, theme switch, sidebar resize | A (call sites) |
| 53 | Body tooltip delegation on `[aria-label]` | confirmed, **added** the `data-tooltip-*` attributes and suppression rules | A |
| 54 | Overlays attach to `activeDocument.body` | **corrected** (narrowed): verified for clipboard helpers; progress bar uses its own document; rest inferred | A |
| 55 | Boot order; "core plugins -> (later) community plugins" | **corrected** -> community plugins are initialised right after core plugins and *before* the vault index, metadata cache and layout load; theme CSS load is not awaited; **added**: plugins load strictly one after another, each awaited | A (async init, the plugin manager's initialise loop and its per-plugin load routine read end to end) |
| 56 | `ServiceWorkerContainer.prototype.register` override; desktop clipboard and `window.open` wrappers | confirmed | A |
| 57 | "No further prototype augmentation in `app.js`" | confirmed for prototypes; **added**: `history.back`/`forward`/`go` are replaced on the main window | A (scan of built-in prototype and global-object assignments) |
| 58 | `CodeMirror`: "optional stub; no acceptance plugin requires it (inferred)" | **corrected** -> required minimal mode registry (new section 10.1) | B: Templater touches it at module evaluation, Dataview in `onload` |
| 59 | `CodeMirrorAdapter` optional | confirmed | B (only optional-chained uses) |
| 60 | `i18next` optional | confirmed | B (no use of the global; Tasks bundles its own) |
| 61 | `mermaid` lazy facade with `initialize`/`render`/`parse`/`mermaidAPI` | confirmed, **added** result shapes, "assign only if unset", and the `pele` global | A, T |
| 62 | `Prism.manual` set before load; `MathJax` config defined before load; `pdfjsLib`/`pdfjsViewer`/`PIXI` lazy | confirmed | A |
| 63 | Summary listed `pdfjsLib` among globals to expose while section 10 calls it out of scope | **corrected** -> out of scope in both places | internal consistency |
| 64 | `require`/`process` "must stay undefined; plugins feature-detect" | **corrected** for `process` -> open point (Calendar reads it unguarded, lazily); `require` confirmed | B |
| 65 | `Capacitor` detection through `window.Capacitor` and a non-web platform | confirmed | A |
| 66 | Moment 2.30.1 with 138 locales; CodeMirror 5.64.0 | versions confirmed; locale count consistent but not executed: the file holds 137 explicit locale definitions, and the built-in English makes 138 | version strings and a count of locale-definition calls in `lib/` |
| 67 | Popout model: `<base href>`, `child.app`, container tree, mirrored classes | confirmed, **corrected** details: two custom properties are also excluded from mirroring; exact relayed event list (20 types) | A |
| 68 | `isRelayed` / `isSynthetic` "popout windows only" | **corrected** -> `isSynthetic` is also set on the app's own synthetic `copy` event in the main window | A |
| 69 | `activeWindow`/`activeDocument` "reassigned on each window's focus event" | **corrected** (wording): child focus, main-window focus on desktop, and child close | A |
| 70 | `Platform.canPopoutWindow` requires the desktop app | confirmed | A (getter) |
| 71 | The app only compares `touchType` with `'stylus'` | confirmed | A |
| 72 | Platform flags are an open architecture question | still open; **added** evidence table (Templater gates Node `require` on `Platform.isDesktop` on its `onload` path; Copilot gates Node access on `isDesktopApp && !isMobile`) | B |
| 73 | (no prior claim) `Buffer` global | **added** row and open point: no acceptance plugin touches it at load; lazy uses listed | B (every use located and classified by enclosing function) |
| 74 | First author's open question: do acceptance plugins need Node modules at load? | partly answered for Copilot: load-time code requires only `obsidian` and two `@codemirror/*` packages (static approximation) | B (reachability over the bundler's lazy-initialiser wrappers) |
| 75 | Body class table is complete | confirmed: no further class found | A: every string passed to a class mutator whose receiver is `body` or a local alias of it; C: every class compounded with `body` in a selector (24, all listed; one belongs to the separate starter page) |
| 76 | (introduced by this pass) what each `load*()` resolves with | confirmed after reading all five loaders; `loadMathJax` resolves with nothing | A, T |

### Added without a prior claim

- `localStorage` key `language` as a plugin-visible contract (A, B).
- Default desktop `<body>` class list as a reference vector (S).
- Typings-versus-bundle rows for `pele`, `CodeMirror`, undeclared `Platform` members.

### Left unverifiable in this pass

- All Chromium-measured outcomes (tag P): layout-dependent results, `animationstart` firing, cross-realm adoption. The
  recorded output exists (187 named results); 18 of its values were spot-checked against section 15 and agree, but
  nothing was re-run, and nothing was measured in WebKit.
- Everything about the mobile entry point (who sets `is-ios`/`is-android`, `isMobileApp`, `isIosApp`, `isAndroidApp`).
  That `process` is undefined there now rests on a plugin author's statement; for `Buffer` it remains an assumption.
- The recommended `Event.prototype.constructorWin` implementation (typings only; no 1.16 bundle available).
- Whether Copilot's lazily wrapped Node `require` calls execute during load: a static approximation says no; not run.
