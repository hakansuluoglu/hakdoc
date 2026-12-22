# Editor layer compatibility: CodeMirror 6 as plugins and themes see it

Scope: what HakDoc's `web/src/editor/` and the editor part of `web/src/obsidian/` must reproduce so that
Obsidian community plugins and themes work unmodified. Reference host: Obsidian 1.15.1 (desktop renderer bundle).

Evidence legend used on every non-obvious claim:

- **(verified: live)** observed in an isolated 1.15.1 instance (own profile + scratch vault) through the DevTools protocol.
- **(verified: static)** read from the 1.15.1 renderer bundle (`app.js`, `lib/codemirror/*`).
- **(verified: typings)** stated by the public `obsidian.d.ts` (MIT).
- **(inferred)** deduced, not directly observed. Treat as a hypothesis to test.

Raw dumps and scratch scripts are in `.research/editor/` and `.research/live/editor/` (git-ignored); an index is in section 11.
Nothing in this document is copied from the host's source; identifiers and class names are interface facts.

## 0. What implementers must do

1. Bundle exactly one copy of `@codemirror/{state,view,language,commands,autocomplete,search,lint,collab}` and
   `@lezer/{common,lr,highlight}` and hand those same module instances to plugins from `require()`, including twelve
   legacy alias names (section 1). Pin `@codemirror/state` 6.7.6 and `@codemirror/view` 6.43.13 (the `obsidian` typings' peer deps).
2. The `@codemirror/language` module given to plugins is **not** stock: it must additionally export
   `tokenClassNodeProp`, `lineClassNodeProp`, `ignoreSpellcheckToken`, `lineHighlighter`, and its `StreamLanguage` must build
   trees whose node **names are the token's class list** (section 5.1). Fork the MIT stream-parser; do not use the stock one.
3. Markdown is tokenized by a CodeMirror-5-style stream mode named `hypermd` registered on a global `window.CodeMirror`
   (mode API only), not by `@lezer/markdown`. Reproduce the token grammar of section 5 exactly: plugins match on node names
   such as `hmd-codeblock`, `formatting-link`, `HyperMD-header`, and themes on `.cm-*` / `.HyperMD-*` classes.
   `window.CodeMirror` must exist **before any plugin `main.js` is evaluated**: Templater calls `defineMode`,
   `registerHelper` and `defineMIME` on it at module top level and Dataview calls `defineMode` in `onload` (section 1.4).
4. Implement `Editor` (section 2) as a thin wrapper over one `EditorView`, with `editor.cm`, `editor.editorComponent`,
   `editor.containerEl`, and the exact clamping rules for positions. `setSelections` ignores `main`; `ch` overflow is not clamped.
5. Seed every markdown editor state with the three exported state fields (`editorEditorField`, `editorInfoField` =
   `editorViewField`, `editorLivePreviewField`) and install the `livePreviewState` view plugin (section 4).
6. Keep the extension order `[local, Compartment(dynamic settings + workspace.editorExtensions), base]` and rebuild the
   compartment on `workspace.updateOptions()`; plugins mutate the array they registered and call `updateOptions()`.
7. Fire `editor-change`, `editor-paste`, `editor-drop`, `editor-menu` with the argument lists of section 3.4; set
   `workspace.activeEditor` on editor focus; drive `EditorSuggest` from a 50 ms debounced update listener (section 4.3).
8. Reproduce the DOM skeleton and state classes of the editor container (section 6) and the Live Preview widget classes and
   reveal rules (section 7); reveal happens only while the editor has focus.
9. Map the `app.json` keys of section 8 onto editor configuration with the listed defaults, and register the `editor:*`
   command ids with the default hotkeys of section 9 (one hotkey is platform-conditional: search-and-replace).
10. Build the edit component as a three-level class chain with constructor `(app, containerEl, owner)` and expose it through
    `app.embedRegistry.embedByExtension.md(...)`: Kanban extracts and subclasses that class during `onload` (section 3.6).
    Honour the ephemeral-state keys of section 3.5 (`line`, `cursor`, `focus`, `scroll`, `subpath`, …).

---

## 1. Packages handed to plugins

### 1.1 The `require` map

Plugin `main.js` is evaluated as `(function anonymous(require, module, exports){ … })` (built with `window.eval`, followed by
a `//# sourceURL=plugin:<encoded plugin id>` comment) with a host `require` that resolves, in this order (verified: static):

1. a **deprecated-alias table**: logs `console.error(new Error('[CM6][<pluginId>] Using a deprecated package: "<name>". …'))`
   and returns the mapped module;
2. the **primary table**;
3. otherwise one of two fall-backs (verified: static, corrected by the verifier):
   - when `body` has the class `emulate-mobile` (desktop app emulating mobile): show a notice
     "`<id>` attempted to load NodeJS package: "`<name>`"", log an error, return `null`;
   - otherwise call the platform `require` if `window.require` exists (desktop), else return **`undefined` silently**
     (no notice, no log) (verified: static). That the real mobile apps take this silent path, i.e. that they have no
     `window.require`, is (inferred): only the desktop bundle was read.

   HakDoc has no `window.require`, so the faithful behaviour is the silent falsy return. Logging a console warning is a
   useful addition; never throw, because plugins guard with `if (fs)`-style checks and expect a falsy value.

After the wrapper runs, the plugin class is `module.exports.default || module.exports` (verified: static); details of the
loader belong to the loader document.

Primary table (verified: static + live, identity-compared by a probe plugin):

| `require(name)` | module instance |
|---|---|
| `obsidian` | the API module |
| `@codemirror/autocomplete` | autocomplete |
| `@codemirror/collab` | collab |
| `@codemirror/commands` | commands |
| `@codemirror/language` | language (patched, see 1.3) |
| `@codemirror/lint` | lint |
| `@codemirror/search` | search |
| `@codemirror/state` | state |
| `@codemirror/text` | **same object as** `@codemirror/state` |
| `@codemirror/view` | view (patched, see 1.3) |
| `@lezer/common` | common |
| `@lezer/lr` | lr |
| `@lezer/highlight` | highlight |

Deprecated aliases (0.19-era package names; each returns the *same object* as its target) (verified: static + live):

| alias | target |
|---|---|
| `@codemirror/closebrackets` | autocomplete |
| `@codemirror/comment` | commands |
| `@codemirror/fold` | language |
| `@codemirror/gutter` | view |
| `@codemirror/highlight` | language |
| `@codemirror/history` | commands |
| `@codemirror/matchbrackets` | language |
| `@codemirror/panel` | view |
| `@codemirror/rangeset` | state |
| `@codemirror/rectangular-selection` | view |
| `@codemirror/stream-parser` | language |
| `@codemirror/tooltip` | view |

Not provided (plugins bundle their own copy): `@codemirror/lang-markdown`, `@lezer/markdown`, `@codemirror/legacy-modes`,
`@codemirror/lang-*`, `@codemirror/theme-*`, `codemirror`, `@replit/codemirror-vim`, `style-mod`, `crelt`, `w3c-keyname`
(verified: static, absent from both tables).

### 1.2 Versions

The host tracks the current 6.x line. Export name sets of all eleven packages equal npm latest on 2026-12-23
(verified: live export dump diffed against a fresh npm install), and class member shapes differ only as listed in 1.3 plus:
host `EditorView` has no static `coveredMargins` (added in view 6.44.0) but has `activateHover` (view 6.42.0), so the
1.15.1 host bundles `@codemirror/view` 6.42.x–6.43.x; host commands has `canUndoSelection` (commands >= 6.11.0)
(verified: live + package changelogs).

Versions HakDoc should bundle (one copy each):

| package | bundle | note |
|---|---|---|
| `@codemirror/state` | 6.7.6 | exact peer dep of `obsidian@1.16.0` typings (verified: `node_modules/obsidian/package.json`) |
| `@codemirror/view` | 6.43.13 | exact peer dep of `obsidian@1.16.0`; already in the repo's `node_modules` |
| `@codemirror/language` | 6.13.x | fork/patch required (1.3) |
| `@codemirror/commands` | 6.11.x | |
| `@codemirror/autocomplete` | 6.20.x | |
| `@codemirror/search` | 6.7.x | |
| `@codemirror/lint` | 6.9.x | |
| `@codemirror/collab` | 6.1.x | |
| `@lezer/common` | 1.5.x | |
| `@lezer/lr` | 1.4.x | |
| `@lezer/highlight` | 1.2.x | |

`@codemirror/language` 6.13 re-exports types from a new `@codemirror/streamparser` package; if that package is installed
make sure the bundler resolves a single copy. Any second copy of `state`/`view` breaks `instanceof` and facet identity and
makes plugin extensions silently inert, so add a build-time check that each package resolves to one path.

### 1.3 Host patches on top of stock CodeMirror (must be reproduced)

All (verified: live shape diff against npm, and static):

- `@codemirror/language` extra exports:
  - `tokenClassNodeProp: NodeProp<string>` – space-separated token names of a token node (section 5.1).
  - `lineClassNodeProp: NodeProp<string>` – space-separated line class names of a line node.
  - `ignoreSpellcheckToken: Facet<string>` – each value is a space-separated list of token names; spans carrying any of
    them get `spellcheck="false"`.
  - `lineHighlighter: Extension` – lowest-precedence view plugin that turns the two props into decorations (section 5.2).
- `StringStream` (language) has one extra method `hideFirstChars(n, fn)` (it temporarily advances an internal `lineStart`,
  which `sol()`, `column()` and `indentation()` take into account, as in CodeMirror 5) and the constructor is
  `(string, tabSize, indentUnit, lookAhead, overrideIndent)`: the look-ahead callback is inserted as the **4th** argument and
  stock's 4th argument `overrideIndent` moves to 5th (verified: static). `stream.lookAhead(n)` returns the text of the n-th
  following line (`""` past the end); the table detection in the markdown mode depends on it.
- `StreamLanguage` (language) tree building is replaced (section 5.1). `mergeTokens` is honoured.
- `@codemirror/view` extra export `PluginField` = `{ define, decorations, atomicRanges, scrollMargins }`, each an object
  whose only member is a no-op `from()` (compat shim for 0.19-era plugins).
- `EditorView` statics: `EDIT_CONTEXT` (set to `false` by the host), `clipboardCopyHook`, `clipboardPasteHook` (facets used
  only by the host; plugins do not rely on them (inferred)).
- `Prec.override = Prec.highest`, `Prec.extend = Prec.high`, `Prec.fallback = Prec.lowest`.
- `Tree.prototype.iterate` accepts the pre-0.20 callback signature: if `spec.enter`/`spec.leave` declares more than one
  parameter it is called as `(type, from, to)` and an error "[CM6] tree.iterate has changed syntax." is logged.
- `EditorState.prototype.tree` exists but is **not a host patch**: the `Language` constructor of the language package
  installs that getter (it returns `syntaxTree(this)`) the first time a language is created. Nothing to implement beyond
  using the package (verified: static, corrected by the verifier; the author had listed it as a host addition).

### 1.4 What still comes from CodeMirror 5

`index.html` loads these scripts before `app.js` (verified: static; they are `defer` scripts, and `app.js` is injected by an
inline script from a `DOMContentLoaded` handler, which runs after deferred scripts):

| file | content |
|---|---|
| `lib/codemirror/codemirror.js` | CodeMirror **5.64.0**, global `window.CodeMirror` (verified: live `CodeMirror.version`) |
| `lib/codemirror/overlay.js` | `CodeMirror.overlayMode` |
| `lib/codemirror/markdown.js` | CM5 modes `xml`, `htmlmixed`, `yaml`, `markdown` (the markdown mode differs from upstream, e.g. `==` highlight with colours and any-character task markers) |
| `lib/codemirror/cm-addons.js` | dialog, continuelist, foldcode, foldgutter, indent-fold, markdown-fold, scrollpastend, searchcursor, active-line |
| `lib/codemirror/vim.js` | the Vim keymap core; exposes global `initVimMode(CodeMirror)` |
| `lib/codemirror/meta.min.js` | `CodeMirror.modeInfo` (157 entries), `findModeByName/MIME/Extension/FileName` |
| `lib/codemirror/modes.min.js` | 115 legacy language modes, **lazy**: loaded the first time `CodeMirror.getMode` returns the `null` mode for a non-empty spec; afterwards every markdown editor re-highlights |

How they are used (verified: static + live):

- The markdown language is `StreamLanguage.define(CodeMirror.getMode({}, {name: "hypermd"}))`. The `hypermd` mode is
  defined inside `app.js` (`CodeMirror.defineMode("hypermd", …)`, MIME `text/x-hypermd`) and wraps the CM5 `markdown` mode.
- Fenced code blocks are highlighted by CM5 modes resolved with `CodeMirror.findModeByName(info)` then `CodeMirror.getMode`.
  If `findModeByName` does not know the info string, the string itself is passed to `getMode` as the mode name, so a mode a
  plugin registered with `CodeMirror.defineMode("<name>", …)` highlights ```` ```<name> ```` blocks (verified: static,
  `lib/codemirror/markdown.js`; Dataview relies on this for its `dataviewjs` keyword).
  Inline/block math uses the CM5 `stex` mode; frontmatter uses `yaml`; HTML uses `htmlmixed`/`xml`.
- The Bases core plugin sets `CodeMirror.modes.base = CodeMirror.modes.yaml` in its enable hook (so ```` ```base ````
  blocks highlight as YAML) (verified: static; it is not done by the editor itself).
- Vim mode: `window.CodeMirrorAdapter` (a CM5-API adapter class over an `EditorView`) and `CodeMirror.Vim`.
- Globals present at runtime: `CodeMirror`, `CodeMirrorAdapter`, `initVimMode` (verified: live).
- Reading-view code highlighting is Prism (`lib/prism.min.js`, lazy), not CodeMirror.

Plugins use the CM5 global directly (verified: static, by reading the public release `main.js` of each plugin in
`.research/plugins/`; this replaces the author's from-memory claim):

- **Templater 2.27.0.** At module top level (during evaluation of `main.js`, before `onload`) it runs a bundled CM5
  `javascript` mode file against `window.CodeMirror`: `defineMode("javascript", …)`, `registerHelper(…)`, eleven
  `defineMIME(…)` calls, and it assigns its own helper as a new property `window.CodeMirror.customOverlayMode` (the host does
  not define that name). A missing `window.CodeMirror` therefore makes the plugin fail to load. Later, when its syntax
  highlighting setting is on, it calls `getMode({}, "javascript")` (and gives up if the result's `name` is `"null"`),
  `defineMode(<its mode name>, factory)` whose factory calls `window.CodeMirror.startState(<javascript mode>)` and returns
  `customOverlayMode(getMode(config, "hypermd"), <its overlay>)` (that helper uses `startState` and `copyState`; the bundled
  javascript mode references `Pass` and `StringStream`), then registers
  `Prec.high(StreamLanguage.define(window.CodeMirror.getMode({}, <its mode name>)))` by pushing it into the array it passed
  to `registerEditorExtension` and calling `app.workspace.updateOptions()`. It also calls
  `view.currentMode.applyFoldInfo(info)`, `app.vault.getConfig("vimMode")` and, only when that is true,
  `window.CodeMirrorAdapter?.Vim.handleKey(view.editor.cm.cm, "i", "mapping")`.
- **Dataview 0.5.68.** In `onload` it calls
  `window.CodeMirror.defineMode(<dataviewjs keyword>, config => window.CodeMirror.getMode(config, "javascript"))` (and the
  same with `"null"` when disabling).
- **Kanban 2.0.51.** Uses `window.CodeMirrorAdapter?.Vim` behind optional chaining only.

Therefore HakDoc needs a real `window.CodeMirror`, created before plugins load, exposing at least: `defineMode`,
`defineMIME`, `registerHelper`, `getMode`, `resolveMode`, `modes`, `mimeModes`, `startState`, `copyState`, `innerMode`,
`StringStream`, `overlayMode`, `findModeByName`, `modeInfo`, `Pass`, `version`, and a `hypermd` mode obtainable through `getMode`.
A working mode registry is enough for Templater, because it registers its own `javascript` mode while `main.js` is
evaluated. A host-provided `javascript` mode (from the lazily loaded legacy modes) matters only for highlighting
```` ```js ```` fences and for Dataview's `dataviewjs` alias when Templater is not installed. Because the
result of `StreamLanguage.define(<plugin mode wrapping hypermd>)` becomes the editor language at `Prec.high`, the patched
stream parser of section 5.1 must work for arbitrary plugin-supplied modes, not only for the host's own mode object.
`window.CodeMirror` must be an extensible object (plugins add properties to it).

**Recommendation (not an observation):** CodeMirror 5, its `markdown` mode, its legacy modes and the HyperMD mode
(`laobubu/HyperMD`) are all MIT-licensed open source. Start from those upstream sources (CM5's standalone mode runner gives
the mode API without the editor), then extend the mode until its token output equals section 5. Do not copy the host's
modified files.

---

## 2. `Editor`

`Editor` is an abstract class exported by `obsidian`; the concrete markdown editor extends it (so
`view.editor instanceof Editor` is true; the concrete class itself is not exported) (verified: static). Instances have three own
properties (verified: live): `cm` (the `EditorView`), `editorComponent` (the edit-mode component, section 3.2),
`containerEl` (= `cm.dom`). There is also a getter `activeCM` = `editorComponent.activeCM`, which is the table-cell
sub-editor's view while a Live Preview table cell is being edited, otherwise `cm`.

### 2.1 Position conversion (load-bearing)

`posToOffset(pos)` on document `doc` (verified: static + live):

- `pos.line < 0` → `0`.
- `pos.line >= doc.lines` → `doc.length`.
- `pos.ch` not finite (missing, `undefined`, `Infinity`) → end of that line.
- `pos.ch < 0` → counted from the line end: `line.from + max(0, line.length + ch)`.
- otherwise `line.from + ch` **without clamping to the line length**. A too-large `ch` spills into following lines;
  past the document end `posToOffset` returns the out-of-range number and any dispatch using it throws
  `RangeError: Selection points outside of document`.

`offsetToPos(offset)`: clamp to `[0, doc.length]`, return `{line: lineNumber - 1, ch: offset - line.from}`.

All `EditorPosition` values are 0-based `{line, ch}`; `ch` counts UTF-16 code units.

### 2.2 Types

```ts
interface EditorPosition { line: number; ch: number }
interface EditorRange { from: EditorPosition; to: EditorPosition }
interface EditorRangeOrCaret { from: EditorPosition; to?: EditorPosition }
interface EditorSelection { anchor: EditorPosition; head: EditorPosition }
interface EditorSelectionOrCaret { anchor: EditorPosition; head?: EditorPosition }
interface EditorChange extends EditorRangeOrCaret { text: string }
interface EditorTransaction {
  replaceSelection?: string;
  changes?: EditorChange[];
  selections?: EditorRangeOrCaret[];
  selection?: EditorRangeOrCaret;
}
type EditorCommandName = 'goUp'|'goDown'|'goLeft'|'goRight'|'goStart'|'goEnd'|'goWordLeft'|'goWordRight'
  |'indentMore'|'indentLess'|'newlineAndIndent'|'swapLineUp'|'swapLineDown'|'deleteLine'|'toggleFold'|'foldAll'|'unfoldAll';
```
(verified: typings)

### 2.3 Public methods

All (verified: static) and, where marked L, also (verified: live) on a scratch note.

| method | semantics over CM6 state |
|---|---|
| `getDoc()` | returns `this`. L |
| `refresh()` | `cm.requestMeasure()`; returns nothing. |
| `getValue()` | `state.doc.toString()` (line separator `\n`). L |
| `setValue(text)` | one dispatch replacing `0..doc.length`; no `userEvent`, no explicit selection (the old selection is mapped through the change, do not rely on its result), no `scrollIntoView`. It is one undoable history event and fires `editor-change`. L |
| `getLine(n)` | text of 0-based line `n`; `n >= lineCount()` → `""`; negative `n` throws CM's "Invalid line number". L |
| `setLine(n, text)` | `replaceRange(text, {line:n, ch:0}, {line:n, ch:getLine(n).length})`. L |
| `lineCount()` | `doc.lines`. A trailing newline yields a final empty line. L |
| `lastLine()` | `doc.lines - 1`. L |
| `getSelection()` | text of the **main** range only. L |
| `somethingSelected()` | `!!getSelection()` – main range only. L |
| `getRange(from, to)` | `doc.sliceString(posToOffset(from), posToOffset(to))`; `from` after `to` → `""`. L |
| `replaceSelection(text, origin?)` | `state.replaceSelection(text)`: replaces **every** range, each cursor ends after its inserted text; `userEvent = origin`; no `scrollIntoView`. L |
| `replaceRange(text, from, to?, origin?)` | change `from..(to ?? from)`; `scrollIntoView: true`; `userEvent = origin`; selection only mapped (a cursor at the insertion point stays before the inserted text). L |
| `getCursor(side = 'head')` | of the main range: `'from'`/`'to'`/`'anchor'`/`'head'`; any other string → `null`. L |
| `listSelections()` | every range as `{anchor, head}` in state order. L |
| `setCursor(pos \| line, ch?)` | number form → `setSelection({line, ch})`; with `ch` omitted the cursor lands at the **line end** (non-finite `ch` rule). L |
| `setSelection(anchor, head?)` | dispatch `{selection: {anchor, head ?? anchor}, scrollIntoView: true}`. L |
| `setSelections(ranges, main?)` | dispatch `EditorSelection.create(ranges)` with `scrollIntoView: true`; each range is `anchor → head ?? anchor`. **`main` is ignored**; the first range is main. CM normalises (sorts/merges) ranges. L |
| `focus()` | `activeCM.focus()`. L |
| `blur()` | `activeCM.contentDOM.blur()`. L |
| `hasFocus()` | `activeCM.hasFocus`. L |
| `getScrollInfo()` | from `cm.scrollDOM`: `{top: scrollTop, left: scrollLeft, clientHeight, clientWidth, height: offsetHeight, width: offsetWidth}` (typings promise only `top`/`left`). L |
| `scrollTo(x?, y?)` | `scrollDOM.scroll(x, y)`; `null`/`undefined` keeps the current value on that axis. |
| `scrollIntoView(range, center?)` | dispatch effect `EditorView.scrollIntoView(EditorSelection.range(from, to), {y: center ? 'center' : 'nearest'})`. |
| `undo()` / `redo()` | history `undo`/`redo` commands on `cm` (not `activeCM`). L |
| `exec(name)` | runs a command on `activeCM`, table in 2.4. An unknown name throws a `TypeError`. L |
| `transaction(tx, origin?)` | one dispatch, see 2.5. L |
| `wordAt(pos)` | `state.wordAt(offset)` → `{from, to}` or `null`. A position at a word edge returns the adjacent word; an empty line returns `null`. L |
| `posToOffset(pos)` / `offsetToPos(n)` | section 2.1. L |
| `processLines(read, write, ignoreEmpty = true)` | see 2.6. L |

### 2.4 `exec` command table

(verified: static map + live identity comparison against the module exports)

| name | implementation |
|---|---|
| `goUp` | `cursorLineUp` |
| `goDown` | `cursorLineDown` |
| `goLeft` | `cursorCharLeft` |
| `goRight` | `cursorCharRight` |
| `goStart` | custom: selection `{anchor: 0}`, `scrollIntoView` |
| `goEnd` | `cursorDocEnd` |
| `goWordLeft` | `cursorGroupLeft` |
| `goWordRight` | `cursorGroupRight` |
| `indentMore` | custom list-aware indent: inserts one indent unit at line start (after any leading blockquote `>` markers) for every selected line (verified: live, inserts `\t` with `useTab`); returns `false` without change when read-only; `userEvent: "input.indent"` (verified: static) |
| `indentLess` | custom list-aware outdent; no-op when read-only; `userEvent: "delete.dedent"` (verified: static) |
| `newlineAndIndent` | `insertNewlineAndIndent` |
| `swapLineUp` / `swapLineDown` | custom wrappers around `moveLineUp`/`moveLineDown`; with `smartIndentList` on and a single selection they move a list item together with its sub-items (inferred from structure); `userEvent: "move.line"` (verified: static) |
| `deleteLine` | `deleteLine` |
| `toggleFold` | `unfoldCode(view) \|\| foldCode(view)` – **unfold is tried first**, fold only if nothing was unfolded (verified: static, corrected by the verifier; the author had the two reversed) |
| `foldAll` | custom: force-parse the whole document (5 s budget), then fold every line for which `foldable()` returns a range |
| `unfoldAll` | `unfoldAll` |

### 2.5 `transaction(tx, origin?)`

(verified: static; behaviour confirmed live)

1. Start a transaction spec with `scrollIntoView: true`.
2. If `tx.replaceSelection` is a string: compute `state.replaceSelection(text)` and take its changes, its selection and
   its effects.
3. Append each `tx.changes[i]` as `{from, to: to ?? from, insert: text}`. **All change positions refer to the document
   before the transaction**; they are combined into a single `ChangeSet` (overlapping changes make CM throw; array order
   is irrelevant).
4. If `tx.selections` is given: selection = one range per entry with `anchor = from`, `head = to ?? from`, positions
   resolved against the document **after** the changes. Else if `tx.selection` is given: same for a single range.
   `selections` wins over `selection`; either overrides the selection from step 2.
5. `userEvent = origin`; dispatch once → one undo step and one `editor-change`.

### 2.6 `processLines(read, write, ignoreEmpty = true)`

(verified: static + live)

1. Collect the 0-based line numbers covered by all selections (ranges merged, ascending). When `ignoreEmpty` is true
   **and** the covered span is more than one line, lines whose text is blank after trimming are skipped.
2. Call `read(line, text)` for every collected line first.
3. Then for every line call `write(line, text, value)`; when `ignoreEmpty` is true and `value === null` the line is skipped.
   Falsy results are dropped; the rest are `EditorChange`s.
4. No changes → nothing is dispatched. Otherwise one `transaction({changes})`. Special case: exactly one selection that is
   a caret at `ch === 0` on the line of the first change → the caret is moved right by the length delta of that change
   (so a prefix inserted at the caret ends up before the caret).

### 2.7 Undocumented members plugins reach for

Present on the concrete editor prototype chain (verified: live prototype dump). Implement the ones in bold first; the
rest can be added on demand.

- own/instance: **`cm`**, **`editorComponent`**, **`containerEl`**, getter **`activeCM`**, `init(component)`.
- geometry: **`coordsAtPos(pos, relativeToScroller?)`** → `{top, left, bottom, right} | null`; **`posAtCoords(x, y)`** →
  `EditorPosition | null`; `posAtMouse(evt)`.
- highlights: **`addHighlights(ranges, cssClass, replaceSameClass?, unfold?)`**, **`removeHighlights(cssClass?)`**,
  `hasHighlight(cssClass?)` (a mark decoration with the given class; the search highlight class is
  `obsidian-search-match-highlight`, the "flash a line/range" class used by navigation is `is-flashing`).
  The third argument, when truthy, first removes the existing highlights **of the same class** (highlights of other classes
  stay); the fourth unfolds any folded range overlapping a new highlight; empty or inverted ranges are skipped.
  `removeHighlights()` without argument removes every class; it does nothing when the editor DOM is not shown or no
  matching highlight exists (verified: static, corrected by the verifier; the author called the third argument `removeOthers`).
- folding: `getAllFoldableLines()`, `getFoldOffsets()`, `foldLess()`, `foldMore()`.
- text helpers: **`insertText(text)`** (append at document end and move the caret there), `searchCursor(query)`,
  `getClickableTokenAt(pos)`, `expandText()`, `setHeading(level)`, `getSelectionHeadingLevel()`,
  `iterateSelectedLines`, `everyLine`.
- formatting: `toggleMarkdownFormatting(kind)`, `clearMarkdownFormatting()`, `toggleHighlight(color?)`, `toggleComment()`,
  `toggleBlockquote()`, `toggleBulletList()`, `toggleNumberList()`, `toggleCheckList(cycle?)`, `isSelectionBlockquote()`,
  `isSelectionBulletList()`, `isSelectionNumberList()`, `isSelectionCheckedTask()`, `isSelectionHighlighted()`,
  `getFormattingRanges()`, `getHighlightSelectionRanges()`.
- insertion: `insertBlock(open, close)`, `insertCodeblock()`, `insertMathBlock()`, `insertCallout()`,
  `insertHorizontalRule()`, `insertMarkdownLink()`, `insertFootnote()`, `insertTable()`, `triggerWikilink(embed)`.
- lists/newlines: `indentList()`, `unindentList()`, `newlineAndIndentContinueMarkdownList()`, `newlineAndIndentOnly()`,
  `newlineOnly()`.
- tables: getter `inTableCell`, `getTableSelection()`.
- static: `commands` (the `exec` map).

Where they live (verified: static): the abstract exported `Editor` class itself implements `getDoc`, `setLine`,
`somethingSelected`, `setCursor`, `posAtMouse`, `insertText`, `processLines`, `setHeading`, `iterateSelectedLines`,
`everyLine`, `getSelectionHeadingLevel`, the `isSelection*` list/quote tests, `toggleBlockquote`, `toggleBulletList`,
`toggleNumberList`, `toggleCheckList`, `insertCallout`, `insertCodeblock`, `insertMathBlock`, `indentList`
(= `exec("indentMore")`), `unindentList` (= `exec("indentLess")`), the three newline helpers and `expandText`, all written
only in terms of the abstract methods. Everything else in the list is on the concrete CodeMirror-backed subclass.

---

## 3. Objects around the editor

### 3.1 `MarkdownView`

Own properties after construction (verified: live `Object.keys`): `app`, `leaf`, `containerEl`, `contentEl`, `headerEl`,
`titleEl`, `titleContainerEl`, `titleParentEl`, `actionsEl`, `backButtonEl`, `forwardButtonEl`, `moreOptionsButtonEl`,
`modeButtonEl`, `icon`, `navigation`, `allowNoFile`, `file`, `data`, `dirty`, `lastSavedData`, `requestSave`,
`savePromise`, `isPlaintext`, `fileBeingRenamed`, `modes`, `currentMode`, `editMode`, `sourceMode`, `previewMode`,
`scroll`, `showBacklinks`, `rawFrontmatter`, `initialScope`, `scope`, `inlineTitleEl`, `metadataEditor`, `backlinksEl`,
`canDropAnywhere`, `leftSidebarToggleEl`.

| member | contract |
|---|---|
| `getViewType()` | `"markdown"` |
| `editor` | prototype getter returning `this.editMode.editor`. Exists in every mode, including reading view. |
| `modes` | `{ source: <edit component>, preview: <preview component> }` |
| `editMode` | the edit component; `type === "source"`. Serves both Source mode and Live Preview. |
| `previewMode` | the reading-view component; `type === "preview"`. |
| `sourceMode` | **legacy shim**: a plain object `{ cmEditor: <the Editor> }`. Not the edit component. |
| `currentMode` | `modes[...]` currently shown. |
| `getMode()` | `currentMode.type`: `"source"` or `"preview"`. Live Preview is `"source"`. |
| `getState()` | `{ file, mode, source, backlinks, backlinkOpts? }` where `mode` = `getMode()` and `source` = `editMode.sourceMode` (`true` = plain Source mode, `false` = Live Preview). |
| `setState(state, result)` | `state.mode` in `modes` switches mode; boolean `state.source` different from the current one toggles Source/Live Preview. |
| `getViewData()` | `currentMode.get()` – in source mode the live editor text. |
| `setViewData(data, clear)` | `clear === true`: every mode gets `set(data, true)` (the editor **state is recreated**, section 4.2), scroll reset, saved folds re-applied. `clear === false`: only the current mode gets `set(data, false)`, which applies a minimal line/character diff as one change with `userEvent: "set"` (cursor and undo history survive). Then frontmatter is re-read. |
| `clear()` | clears every mode. |
| `showSearch(replace = false)` | opens the in-file search of the current mode. |
| `toggleMode()` | flips `state.mode` through `leaf.setViewState`. |
| `undo()` / `redo()` | forward to `editMode.editor`. |
| `data` | last text synced out of the editor; updated by `onInternalDataChange()`. |
| `getEphemeralState()` / `setEphemeralState(state)` | section 3.5. |
| `canShowProperties()` | `false` in plain Source mode, otherwise `propertiesInDocument === "visible"`. |
| `updateOptions()` | calls `updateOptions()` on every entry of `modes`. |
| static `VIEW_TYPE` | `"markdown"` (undocumented static). |

All rows of this table (verified: static, re-read by the verifier). Mode switching (`setMode`, reached through `setState`):
when leaving the edit mode the file is saved first; fold info is taken from the old mode and saved; the new mode is shown and
receives `set(this.data, false)`, the saved scroll, and the fold info; then `data-mode` is updated.

`containerEl` (`.workspace-leaf-content`) carries `data-type="markdown"` and `data-mode="source" | "preview"`
(verified: live). Default mode for new views is `app.json` `defaultViewMode` (fallback `"source"`).

### 3.2 The edit-mode component (`view.editMode`, also `editor.editorComponent`)

A `Component`. Own properties (verified: live): `app`, `owner` (the `MarkdownView` or other `MarkdownFileInfo`), `view`
(same as `owner` for a `MarkdownView`), `containerEl`, `editorEl` (`.markdown-source-view`), `sizerEl` (`.cm-sizer`),
`cm`, `editor`, `editorSuggest` (the workspace-wide suggest manager), `clipboardManager`, `search`, `type` (`"source"`),
`sourceMode` (boolean: `true` when Live Preview is off), `cmInit`, `tableCell`, `cursorPopupEl`, `cssClasses`,
`parseFrontmatter`, `isScrolling`, `scrollerHeight`, `cleanupFns`, `livePreviewPlugin`, `localExtensions`,
`propertiesExtension`, `requestOnInternalDataChange`, `requestSaveFolds`.

Methods plugins call (verified: live prototype): `get()`, `set(data, clear)`, `clear()`, `show()`, `hide()`, `focus()`,
`getScroll()`, `applyScroll(n)`, `getFoldInfo()` → `{folds: {from, to}[] (0-based lines), lines}`, `applyFoldInfo(info)`,
`updateOptions()`, `getDynamicExtensions()`, `getLocalExtensions()`, `toggleSource()`, `setCssClass(classes)`,
`onUpdate(update, changed)`, `highlightSearchMatches(...)`, `getSelection()`, getters `file`, `path`, `activeCM`.

Other members read statically that implementers need (verified: static):

- `buildLocalExtensions()` (called once, result cached in `localExtensions`; `destroy()` clears the cache),
  `onConfigChanged(key)`, `onMenu(menu)` (hook, section 3.4), `tryCollapseListMarker(view, text)`, `tryPasteUrl(view, text)`,
  `saveHistory()`, `resetSyntaxHighlighting()`, `destroy()`, `reinit()`, `reparent(containerEl)`, `showSearch(replace)`,
  `getEphemeralState(state)` / `setEphemeralState(state)` (section 3.5).
- `highlightSearchMatches(ranges, scroll = true, moveCursor = true, replaceSameClass = true)`: an empty list removes the
  `is-flashing` highlights; otherwise adds `is-flashing` highlights (unfolding), puts the cursor at the first range's start
  and scrolls the first range to the centre.
- `toggleSource()`: flips `sourceMode`, then `updateOptions()`.
- `updateOptions()`: nothing before the first `set`/`clear`; otherwise one dispatch carrying the compartment reconfigure
  **and** the field effect that sets `editorLivePreviewField` to `!sourceMode`.

The typings name the `MarkdownView` edit component **`MarkdownEditView`** (`implements MarkdownSubView, HoverParent,
MarkdownFileInfo`; constructor `(view: MarkdownView)`; members `app`, `hoverPopover`, `clear()`, `get()`, `set(data, clear)`,
`get file()`, `getSelection()`, `getScroll()`, `applyScroll(n)`) and `MarkdownSubView` = `{getScroll, applyScroll, get, set}`
(verified: typings). In the 1.15.1 runtime the `obsidian` module has **no `MarkdownEditView` export** (verified: static, the
name does not occur in the bundle), so plugins cannot `instanceof` it; exporting the class from HakDoc's module is harmless
and matches the newer typings. The class chain is described in section 3.6.

### 3.3 `MarkdownFileInfo` and `workspace.activeEditor`

`MarkdownFileInfo` (verified: typings): `{ app: App; get file(): TFile | null; hoverPopover: HoverPopover | null; editor?: Editor }`.
`MarkdownView` satisfies it. Other implementers exist (embedded editors such as the canvas card editor and the hover
editor), so plugin code receives "MarkdownView or MarkdownFileInfo".

`workspace.activeEditor` (verified: static):

- getter: `this._activeEditor ?? this.getActiveViewOfType(MarkdownView)`.
- setter: ignored when the value is a `MarkdownView`, otherwise stores `_activeEditor`.
- `_activeEditor` is reset to `null` whenever the active leaf changes.
- `workspace.unsetActiveEditor(info?)` (undocumented): clears `_activeEditor` when called without argument or when
  `_activeEditor === info`. Embedded editors call it when their editor is destroyed or the embed unloads. Because the setter
  ignores `MarkdownView`s, and `setActiveLeaf` returns early (without the reset) when the leaf is already active, focusing
  a note's own editor does **not** clear an embedded editor of the same leaf that was active before; only a change to a
  different active leaf or `unsetActiveEditor` does (verified: static, both code paths read; the resulting user-visible
  behaviour was not observed live).
- every editor's DOM `focus` handler assigns `workspace.activeEditor = owner`.

Editor commands (`editorCallback` / `editorCheckCallback`) resolve their target from `workspace.activeEditor`
(verified: static): no active editor → unavailable; if it is a `MarkdownView` whose title or inline title is focused →
unavailable; if `activeEditor.getMode() === "preview"` and the command lacks `allowPreview` → unavailable; if it is a
`MarkdownView` and focus is inside `.metadata-container` and the command lacks `allowProperties` → unavailable. Then
`editorCheckCallback(checking, ctx.editor, ctx)` or, when not checking, `editorCallback(ctx.editor, ctx)`.

Two details of that path (verified: static):

- `getMode()` is called on **whatever** object is the active editor, not only on `MarkdownView`. Every `MarkdownFileInfo`
  owner HakDoc creates (embeds, hover editors, canvas cards) must therefore have `getMode(): "source" | "preview"`; the
  host's markdown embed returns `"source"` while its editor exists and `"preview"` otherwise. Kanban's fake owner object
  supplies `getMode: () => "source"` for the same reason.
- `commands.addCommand(cmd)` implements this by **assigning `cmd.checkCallback`** on the command object when it has
  `editorCallback` or `editorCheckCallback` (and records it in `commands.editorCommands[id]`). The wrapper returns `null`
  when there is no usable active editor, the `editorCheckCallback` result otherwise, and for `editorCallback` commands
  `true` (running the callback only when not checking). A command with `mobileOnly: true` is dropped entirely on non-mobile.

### 3.4 Workspace events

| event | arguments | when (verified: static unless noted) |
|---|---|---|
| `editor-change` | `(editor: Editor, info: MarkdownView \| MarkdownFileInfo)` | synchronously inside the editor's update listener for **every** view update with `docChanged`, including programmatic changes, `setValue`, and diff-sets with `userEvent "set"` (verified: live, 17 dispatches → 17 events). Not fired when the state is recreated by `set(data, true)`: the host replaces the state with `view.setState(...)` and follows it only with effect-only dispatches, none of which has `docChanged` (verified: static for the host side; that CodeMirror's `setState` itself notifies no update listener is stock behaviour, not re-tested here). Plugins that mirror document content must therefore also listen to `file-open` / `active-leaf-change`. |
| `editor-selection-change` (undocumented) | `(editor, info)` | view update with `selectionSet`, a user doc change, or `focusChanged`. |
| `editor-paste` | `(evt: ClipboardEvent, editor: Editor, info)` | DOM `paste` on the editor, only if `evt.defaultPrevented` is false. If a handler calls `preventDefault()` the host does nothing further. |
| `editor-drop` | `(evt: DragEvent, editor: Editor, info)` | DOM `drop` of **external** data (not an in-app drag of a file/link/heading), only if not already default-prevented; `preventDefault()` suppresses the host handling. |
| `editor-menu` | `(menu: Menu, editor: Editor, info)` | on `contextmenu` in the editor, after the edit component filled the menu. Order: host items → **`editor-menu` event** → the component's `onMenu(menu)` hook (subclasses append more items here, e.g. the table-cell editor adds table actions) → `menu.showAtMouseEvent(evt)`. On mobile the event is skipped when the tap hit a clickable token (link, tag) unless the menu was requested explicitly. Section ids used by the host builder (verified: static, full enumeration of the builder and its two helpers): `title`, `correction`, `spellcheck`, `selection`, `action`, `clipboard`, `selection-link`, `selection.format` with `.basic` / `.advanced` / `.danger`, submenu `selection.paragraph` with `.list` / `.heading` / `.block`, submenu `selection.insert` with `.basic` / `.advanced`, submenu `info.copy`. Link and tag targets add further sections through the workspace's link-menu helpers (not enumerated). |
| `markdown-scroll` (undocumented) | `(view: MarkdownView)` | editor or preview scrolled. |
| `codemirror` | — | **no longer exists** in 1.15.1 typings or bundle. `Plugin.registerCodeMirror(cb)` and `Workspace.iterateCodeMirrors(cb)` remain as empty no-op methods; provide the same stubs. |

`editor-change` and `editor-selection-change` are fired by the markdown edit component (the middle class of section 3.6),
so they also fire for embedded editors, with that editor's owner as `info`. `markdown-scroll` is also fired by markdown
embeds with the embed object as argument (verified: static).

### 3.5 Ephemeral state (cursor, scroll, "go to line")

Added by the verifier (verified: static). Plugins use this constantly through `leaf.openFile(file, {eState})`,
`leaf.setEphemeralState(s)`, `view.setEphemeralState(s)` and `view.getEphemeralState()`.

`MarkdownView.getEphemeralState()` returns the base view's object plus, from the current mode, in edit mode
`cursor: {from: {line, ch}, to: {line, ch}}` where **`from` is the main selection's anchor and `to` its head**, plus
`scroll` when the view has a recorded scroll position.

`MarkdownView.setEphemeralState(s)` handles, in this order:

1. `s.rename` (`"start"` | `"end"` | other truthy): if the inline title is visible and the view is scrolled to the top,
   focus the inline title (caret at start/end, or all selected) and delete the key.
2. the base view handling.
3. `s.subpath` (e.g. `"#Heading"` or `"#^blockid"`): resolved against the file's metadata cache; on success sets
   `s.line`, `s.startLoc`, `s.endLoc` (or `null`) on the same object.
4. the current mode's `setEphemeralState(s)`; in edit mode that is:
   - `s.cursor` with a `from`: `editor.setSelection(cursor.from, cursor.to)` and restore the previous scroll offsets; on
     desktop this also forces focus;
   - `s.focus` focuses the editor (on mobile only if `s.focusOnMobile` is also set); `s.focusMetadata` tries the
     properties editor first;
   - `s.scroll` (own property): `applyScroll(s.scroll)`;
   - then exactly one highlight rule, first match wins:
     `startLoc`/`endLoc` both not `undefined` → flash the range `{line, ch: col}`..end (`endLoc === null` means to the end of
     the document); else `line >= 0` → flash the whole line (the selection is first set to the line end, but the flash helper then moves the
     cursor to the range start, so the caret **ends at column 0 of that line**); else
     `propertyMatches`; else `match: {content, matches}` → flash those ranges.
     "Flash" = `highlightSearchMatches` of section 3.2 with its defaults: class `is-flashing`, cursor moved to the start of
     the first range, that range scrolled to the centre. So `openFile(file, {eState: {line: n}})` leaves the caret at
     `{line: n, ch: 0}` with line `n` centred and flashing.
5. an own `scroll` key is recorded on the view.

### 3.6 Class chain of the edit component and the embedded-editor back door

Added by the verifier (verified: static for the host; verified: static in Kanban 2.0.51's public `main.js` for the usage).

The edit component is three classes deep:

| level | role | constructor | adds |
|---|---|---|---|
| base | generic CodeMirror host (also used by the table-cell sub-editor) | `(app, containerEl, owner)` | `cm`, `editor`, `editorEl`, clipboard manager, base local extensions, `set`/`get`/`clear`, `updateOptions`, base dynamic extensions, context menu builder |
| markdown | markdown editor | same `(app, containerEl, owner)` | language, list keys, fold/indent/line-number dynamics, `setCssClass`, search, `onUpdate` that fires `editor-change` / `editor-selection-change` |
| leaf classes | `MarkdownView`'s edit mode (`MarkdownEditView`, constructor `(view)`) and the markdown **embed** editor (constructor `(embed)`, passing `embed.app, embed.editorEl, embed`) | | properties extension, save plumbing, scroll sync |

Kanban's `onload` obtains the **markdown level** class like this and throws if any step is missing:

1. `embed = app.embedRegistry.embedByExtension.md({app, containerEl: createDiv(), state: {}}, null, "")` – the registered
   creator for the `md` extension, signature `(ctx, file, subpath)`; it returns the markdown embed object described below
   unless `ctx.displayMode` is truthy (then a display-only class without an editor is returned);
2. `embed.load()`, `embed.editable = true`, `embed.showEditor()` – `showEditor` is a no-op unless `editable` is true;
   it creates `embed.editMode` (an instance of the embed leaf class) if absent and calls `editMode.set(embed.text, true)`;
3. `Ctor = Object.getPrototypeOf(Object.getPrototypeOf(embed.editMode)).constructor` – i.e. the parent class of the embed's
   edit class, which must be the markdown-level class;
4. `embed.unload()`.

Later it instantiates subclasses of `Ctor` with `(appProxy, containerEl, owner)` where `owner` is a plain object
`{app, showSearch, toggleMode, onMarkdownScroll, getMode: () => "source", scroll: 0, editMode: null, get editor(), get file(), get path()}`
and `appProxy` is a `Proxy` of `app` whose `vault.config` reports `showLineNumber`, `foldHeading`, `foldIndent` as `false`.
It then reads `instance.cm`, calls `instance.set(text)` with **one** argument (the first `set` always builds the state),
stores `owner.editMode = instance`, overrides `buildLocalExtensions()` (calling `super` and pushing its own
`Prec.highest` keymap and DOM handlers), assigns `app.workspace.activeEditor = owner` / `= null`, and when
`Platform.isMobile` is true calls `app.mobileToolbar.update()`.
So the markdown-level class must: take exactly those three constructor arguments, work with an owner that is not a view
(no `save`, no `leaf`), read settings in a way such a proxy can intercept (the host's `vault.getConfig(key)` reads
`vault.config[key]`, falling back to the defaults table), keep `buildLocalExtensions` / `getDynamicExtensions` /
`onUpdate` overridable, and HakDoc needs an `app.mobileToolbar` object with `update()` if it ever reports
`Platform.isMobile`.

Host embed object members relevant here (verified: static): `app`, `containerEl`, `file`, `state`, `hoverPopover`, `editable`
(default `false`), `text`, `previewEl`, `editorEl` (both `div.markdown-embed-content`), `previewMode`, `editMode` (null
until `showEditor`), `showEditor(coords?)`, `showPreview(save?)`, `destroyEditor(save?)`, `set(text, clear)`,
`save(text, saved?)`, `getMode()`, `toggleMode()`, `showSearch(replace)`, getters `editor`, `path`, `scroll`; on `load` it
shows the editor when `state.mode === "source"`, otherwise the preview.

---

## 4. `obsidian` exports for editor extensions

### 4.1 State fields and the Live Preview view plugin

(verified: static + live identity checks)

| export | type | value |
|---|---|---|
| `editorEditorField` | `StateField<EditorView>` | the editor's own `EditorView` |
| `editorInfoField` | `StateField<MarkdownFileInfo>` | the owner; for a note tab this **is** the `MarkdownView` instance |
| `editorViewField` | same object as `editorInfoField` (`===`) | deprecated alias |
| `editorLivePreviewField` | `StateField<boolean>` | `true` in Live Preview, `false` in Source mode |
| `livePreviewState` | `ViewPlugin<{ mousedown: boolean }>` | `view.plugin(livePreviewState)?.mousedown` is `true` while the primary button is held down in the editor; Live Preview decorations are frozen (only mapped through changes) during that time |

All three fields come from one factory: `create()` returns a default (`null`, `null`, `false`), each editor state supplies
the real value with `field.init(() => value)`, and a single shared `StateEffect<{field, value}>` updates a field when
`effect.value.field === field`. Toggling Live Preview dispatches that effect for `editorLivePreviewField` together with
the compartment reconfigure.

Typical plugin usage that must work: `state.field(editorInfoField).file`, `state.field(editorInfoField).app`,
`state.field(editorLivePreviewField)`, `state.field(editorEditorField).dom`, and from a `ViewPlugin`,
`view.state.field(editorInfoField).editor`.

### 4.2 Extension assembly and `registerEditorExtension`

Every markdown editor state is created with (verified: static):

```
[ local extensions,  Compartment.of(dynamic extensions),  base extensions ]
```

- **local** (per editor, built once and cached), in this order (verified: static, order re-read by the verifier).
  Base level: `editorEditorField.init`, `editorInfoField.init`, the update listener, one keymap that claims
  `ArrowUp`/`ArrowDown`/`Enter`/`Tab` while a suggestion popup is open and whose `Escape` clears all highlights (and
  reports "not handled"), an iOS-app-only input fix, the clipboard copy/paste hooks, DOM handlers (`dragstart`, `dragover`,
  `drop`, `paste`, `focus`, `blur`). Markdown level appends: the markdown language (full or no-frontmatter variant), the
  hanging-indent plugin, a scroll handler for the table-cell editor, a `Prec.high` `ArrowUp` binding (moves into the
  properties/inline title from the first line, never consumes the key), then one keymap with `Enter` / `Shift-Enter`
  and `Tab` / `Shift-Tab`. In that keymap `Enter` and `Shift-Enter` return "handled" only when `smartIndentList` is on
  (otherwise they fall through to the base keymap); `Tab` always runs `editor.indentList()` and `Shift-Tab`
  `editor.unindentList()` and both always report "handled".
- **dynamic** (rebuilt on every `updateOptions()`), in this order: tab size, indent unit, smart-list facet, RTL theme,
  content attributes (`spellcheck`, `autocorrect="on"`, `autocapitalize="on"`, `contenteditable="true"`),
  `editorLivePreviewField.init`, Live Preview plugins (only in Live Preview), bracket closing (if enabled: the
  close-brackets extension, its `Backspace` keymap, the `closeBrackets` language data, an input handler), Vim (if
  `app.isVimEnabled()`), then **`...app.workspace.editorExtensions`**, then the subclass additions: line numbers (gutters,
  a gutter marker extension, `lineNumbers()`), a smart-list extension (when `smartIndentList`), indent guides, folding
  (`codeFolding()`, the fold-indicator widgets, then the heading, indent and frontmatter services), a frontmatter typing
  helper (when either auto-pair setting is on and the editor parses frontmatter), and last the properties extension
  (Live Preview only). The embed editor additionally appends an `Escape` binding that switches the embed back to preview.
- **base** (shared constant), in order: exception sink (`console.error`), a host selection-drawing extension, multiple
  selections, `rectangularSelection`, `history()`, an empty "folded code" phrase, `EditorView.lineWrapping`, per-line
  text direction, `indentOnInput()`, `lineHighlighter`, the highlight field (lowest precedence), the active-line plugin
  (`cm-active`), an input handler, triple-click line selection, Alt-click range adding, the `ignoreSpellcheckToken`
  value, the base keymap (9.2), an indent service that returns the current line's leading-whitespace column, and a
  `compositionend` handler that dispatches an empty transaction 100 ms later. There is no `bracketMatching()` and no
  stock `highlightActiveLine()` (verified: static, names resolved live against module exports).

Consequences:

- Plugin extensions have higher precedence than the base keymap/default behaviour and lower precedence than the local
  bindings (suggest keys, list `Enter`/`Tab`) unless wrapped in `Prec.high`/`Prec.highest`.
- `Plugin.registerEditorExtension(ext)` calls `workspace.registerEditorExtension(ext)` (push onto
  `workspace.editorExtensions`, then `workspace.updateOptions()`) and registers a cleanup calling
  `workspace.unregisterEditorExtension(ext)` (remove by identity, then `updateOptions()`). `workspace.updateOptions()` (no-op
  before layout-ready) walks **all leaves** and calls `view.updateOptions()` on every `MarkdownView`, which reconfigures the
  compartment in each mode. Editors that are not a `MarkdownView` mode (embeds, table cells, plugin-created instances such
  as Kanban's) are **not** reached by it; they pick up the current array only when they rebuild for another reason
  (their own `updateOptions()`, a config change, or a new state).
  Plugins register an **array**, later mutate it in place and call `app.workspace.updateOptions()`; keep object identity
  and re-read the array on each rebuild (verified: typings; Templater does exactly this, section 1.4).
- Opening another file in the same tab calls `set(data, true)`, which builds a **new `EditorState`** from the three
  groups, plus, in this "clear" case, the initial value `true` for the after-load reveal-suppression field (section 7.1),
  plus the saved history field if one exists for that path with the same document length (the host keeps the last 20
  files' histories in memory). After `setState` it dispatches effect-only transactions and resets the scroll position.
  Plugin `StateField`s are therefore re-created per file load; `ViewPlugin`s are destroyed and re-created.
  The very first `set` of an editor always takes this path, whatever `clear` is.
- An external modification of the open file goes through `set(data, false)` (diff change, `userEvent: "set"`).
  Host code treats a transaction as "user edit" when its `userEvent` annotation is not `"set"`.

### 4.3 `EditorSuggest<T>`

Class hierarchy: `EditorSuggest<T> extends PopoverSuggest<T>`. Base members (verified: static): `app`, `scope` (a `Scope`
whose parent is the app scope; `Escape` closes), `suggestEl` (`div.suggestion-container`), `suggestInnerEl`
(`div.suggestion`), `suggestions` (chooser; `setSuggestions(values)`), `isOpen`, `open()`, `close()`,
`reposition(rect, dir)`. `EditorSuggest` adds `context: EditorSuggestContext | null`, `limit = 100`,
`setInstructions(items)` (renders `div.prompt-instructions` inside `suggestEl`), and prevents default on `mousedown` in
the popup so the editor keeps focus.

```ts
interface EditorSuggestTriggerInfo { start: EditorPosition; end: EditorPosition; query: string }
interface EditorSuggestContext extends EditorSuggestTriggerInfo { editor: Editor; file: TFile }
```

`file` is `TFile | null` in `onTrigger` (verified: typings): editors without a file (embedded or plugin-created ones) pass
`null`, and the same `null` is then stored in `context.file`.

Abstract methods the plugin implements: `onTrigger(cursor, editor, file) → EditorSuggestTriggerInfo | null`,
`getSuggestions(context) → T[] | Promise<T[]>`, `renderSuggestion(value, el)`, `selectSuggestion(value, evt)`.

Lifecycle (verified: static):

1. Each editor's update listener debounces by **50 ms** and then calls
   `workspace.editorSuggest.trigger(editor, file, typed)` whenever an update had `focusChanged || docChanged || selectionSet`.
   `typed` is `true` if, since the last call, some transaction was a document change with a `userEvent` of `input…` or
   `delete…` (and not `"set"`).
2. The manager does nothing unless `editor.cm.hasFocus`. It walks its `suggests` array **in registration order** (four
   built-in suggesters come first: they are added in the manager's constructor) and calls `suggest.trigger(editor, file, typed)`
   until one returns `true`; if `typed`, that one becomes `currentSuggest` (closing the previous one). If none returns
   `true` the current popup is closed.
3. `suggest.trigger`:
   - if the main selection is not a caret (`getCursor('from')` differs from `getCursor('to')`): `context = null`, return `false`;
   - `info = this.onTrigger(cursor, editor, file)`; if falsy: `context = null`, return `false`;
   - `this.context = { editor, file, start: info.start, end: info.end, query: info.query }`;
   - if `typed || this.isOpen`: `r = this.getSuggestions(context)`; an array → `showSuggestions(r)`; a promise → awaited,
     and if the editor lost focus meanwhile the popup closes, otherwise a truthy result is shown; a falsy non-promise
     result returns `undefined` (falsy) from `trigger`;
   - return `true`.
4. `showSuggestions(list)`: empty → `close()`; else truncate to `limit` (if `limit > 0`), set the chooser's items and
   position the popup below the rectangle spanning `coordsAtPos(context.start)`..`coordsAtPos(context.end)` (opening it,
   which pushes `scope` onto the app keymap).
5. While open, `ArrowUp`/`ArrowDown`/`Enter`/`Tab` are consumed by the popup scope (the editor's local keymap reports them
   handled). Choosing calls `selectSuggestion(value, evt)`; the plugin typically uses `this.context.editor.replaceRange`
   and then `this.close()`.
6. `close()` sets `context = null` and detaches. The manager also closes on editor blur, on click in the view, when the
   mode is hidden and when the editor is destroyed; the popup is repositioned on scroll.

`Plugin.registerEditorSuggest(s)` appends to `workspace.editorSuggest.suggests`; unloading removes it (closing it if current).

### 4.4 `syntaxTree` expectations

- `syntaxTree(state)` returns the tree of the stream language described in section 5; top node name `Document`;
  `state.facet(language).name === "hypermd"`; the language is a `StreamLanguage` instance (verified: live).
- The tree may be incomplete beyond the viewport; plugins call `ensureSyntaxTree(state, upto, timeout)` and
  `syntaxTreeAvailable`. Host code itself force-parses for fold-all.
- Plugins iterate with `tree.iterate({from, to, enter(node) {…}})` and test `node.name` / `node.type.name` with
  `includes`, `startsWith`, regexes, or split on `_`; or read `node.type.prop(tokenClassNodeProp)`.
- There is **no** `HighlightStyle`/tag-based highlighting for markdown: colours come only from the `cm-*` classes.
- `state.languageDataAt("closeBrackets", pos)` returns `[{brackets: [...]}]` built from settings (section 8);
  `commentTokens` is empty (verified: live).

### 4.5 Folding

- Standard `@codemirror/language` folding state is used: `foldable`, `foldEffect`, `unfoldEffect`, `foldedRanges`,
  `foldState`, `codeFolding()`. The placeholder is `span.cm-foldPlaceholder` with text `…` (verified: live).
- Three `foldService`s (verified: static + live `foldable()` results):
  - **heading** (if `foldHeading`): a line is a heading if it is an ATX heading whose first token contains `header`, or if
    the next line is a setext underline; range = end of the heading line → end of the last line before the next heading
    of the same or higher level (or document end). No range if nothing follows.
  - **indent** (if `foldIndent`): for a non-blank line with indentation column `c`, range = end of that line → end of the
    last following line with indentation `> c`, skipping blank lines, stopping at the first non-blank line with
    indentation `<= c`. This is what folds list items.
  - **frontmatter** (if either fold option is on and the editor parses frontmatter): from offset 0 of an opening `---`
    line that is preceded only by blank lines → end of the closing `---` line.
- Fold UI is **not** a gutter: a widget `div.cm-fold-indicator[contenteditable=false] > div.collapse-indicator.collapse-icon > svg.svg-icon.right-triangle`
  is inserted at the start of each foldable line (after the indentation span in nested list lines). When folded both
  divs get `is-collapsed`. The container has `is-folding` when either fold option is on (verified: live).
- Fold persistence: `editMode.getFoldInfo()` → `{folds: [{from: startLine, to: endLine}], lines: doc.lines}`; applied only
  if `lines` still matches. `applyFoldInfo(info)` first unfolds everything, then for each entry folds the range that
  `foldable()` reports for line `from`, extended to the end of line `to` if that is further. Storage is per vault in
  `localStorage` under the key `<appId>-note-fold-<file path>` through `app.foldManager` (`load(file)`, `save(file, info)`,
  `loadPath(path)`, `savePath(path, info)`); an info with no folds is stored as `null`. It is saved 500 ms (debounced) after
  a fold/unfold effect, when the mode is switched and when the file is unloaded; it is re-applied by
  `setViewData(data, true)` (verified: static, added by the verifier). For a `MarkdownView` whose properties are shown,
  a collapsed properties block is represented as an extra first entry `{from: 0, to: 0}`.

---

## 5. Markdown syntax tree and token contract

### 5.1 From stream token to node name (verified: static, confirmed by live tree dumps)

For each line the patched stream parser does:

1. Call the mode's `token(stream, state)` repeatedly. Each call returns a space-separated **style string** (or null).
2. Split the style on spaces. Entries matching `line-<x>` or `line-background-<x>` are removed and `<x>` is added to the
   line's **line-class set**. (`line-parse-next` is an internal flag: it is removed and never emitted.)
3. The remaining entries are sorted with JavaScript's default `Array.prototype.sort` (UTF-16 code unit order, so capitals
   sort before lower case) and joined with a single space. **Duplicates are kept.** This is the token's class string `cls`.
4. Consecutive tokens with the same `cls` and touching ranges are merged into one.
5. Each token becomes a leaf node whose **type name is `cls` with every space replaced by `_`** and which carries
   `tokenClassNodeProp = cls`. Text for which the mode returned null/empty produces **no node**.
6. If the line-class set is non-empty, its members are sorted the same way and joined; a node with that name
   (underscores) and `lineClassNodeProp = "<classes>"` is emitted spanning the **whole line**, as the **parent** of that
   line's token nodes. Lines without line classes have their tokens directly under `Document`.
7. For an empty line the mode's `blankLine(state)` result is processed for line classes only.
8. Node types are interned by name in one global table (id = insertion order); the top type is `Document`.

Details re-read by the verifier (verified: static):

- The `line-…` test is the pattern `line-` + optional `background-` + rest; the **rest** is what enters the line-class set,
  so `line-parse-next` contributes the member `parse-next`, which is removed from the set at the end of the line and
  returned to the parse loop as a "keep going with the next line" flag. Empty entries (double spaces) are dropped.
- The per-line merge of step 4 is unconditional; the mode's `mergeTokens !== false` additionally lets a token merge with the
  previous buffer entry of the same type. A null-styled gap prevents merging because the ranges no longer touch.
- The stream for each line is created as `new StringStream(lineText, tabSize, indentUnit, lookAhead)` with `tabSize` and
  `indentUnit` taken from the editor state when a parse context exists, else `4` and `2`.
- The intern table is shared by token names and line names and keyed by the class string: the first use of a given string
  decides whether its type carries `tokenClassNodeProp` or `lineClassNodeProp`. The host's vocabularies do not overlap, so
  this only matters for plugin-defined modes.
- Each finished chunk tree stores a copy of the mode state in a per-node prop so parsing can resume; buffers are built with
  a maximum buffer length of 512 (structure detail, not visible through node names).
- Indentation queries call the mode's `indent(state, textAfter, context)`; a result whose string form is `CodeMirror.Pass`
  is treated as "no opinion" (this is why CM5 modes returning `CodeMirror.Pass` keep working).

Examples (verified: live):

| source | node name | prop |
|---|---|---|
| `## ` in `## Title` | `formatting_formatting-header_formatting-header-2_header_header-2` | token |
| `Title` | `header_header-2` | token |
| the heading line | `HyperMD-header_HyperMD-header-2` | line |
| `Other` in `[[Other]]` | `hmd-internal-link` | token |
| `#` of `#tag` | `formatting_formatting-hashtag_hashtag_hashtag-begin_meta_tag-tag` | token |
| ```` ```js ```` line | `HyperMD-codeblock_HyperMD-codeblock-begin_HyperMD-codeblock-begin-bg_HyperMD-codeblock-bg` | line |

### 5.2 From node to DOM classes (verified: static + live DOM)

`lineHighlighter` walks the tree over the visible ranges:

- line node → `Decoration.line({attributes: {class: <lineClassNodeProp>}})` at the line start, so the `.cm-line` element
  gets the classes **verbatim, no prefix** (`HyperMD-header HyperMD-header-2`).
- token node → `Decoration.mark({class: <each token name prefixed with "cm-">})`; if any token name is listed in an
  `ignoreSpellcheckToken` value the mark also sets `spellcheck="false"`.

The host's `ignoreSpellcheckToken` value is: `url inline-code property footref hmd-footnote math link-has-alias
formatting-link hmd-codeblock blockid hmd-frontmatter hashtag`.

So `strong` → `<span class="cm-strong">`, `formatting formatting-strong strong` →
`<span class="cm-formatting cm-formatting-strong cm-strong">`.

### 5.3 Language variants

Three `StreamLanguage`s over the same mode (verified: static):

| variant | mode options | used for |
|---|---|---|
| full | defaults | note editors |
| no frontmatter | `front_matter: false` | editors that are not a whole file (`parseFrontmatter === false`) |
| inline only | `front_matter, table, fencedCodeBlockHighlighting, taskLists, headers, blockquotes, indentedCode, lists, hr, blockId` all `false` | table-cell sub-editor |

Mode option defaults: `front_matter, math, table, toc, orgModeMarkup, hashtag, fencedCodeBlockHighlighting,
highlightFormatting, taskLists, strikethrough, highlight, headers, blockquotes, indentedCode, lists, hr, blockId` = true;
`emoji` = false. Token type overrides: list levels → `list-1`/`list-2`/`list-3`, code → `inline-code`,
hashtag → `hashtag meta`, hr → `hr` plus line classes `HyperMD-hr`/`HyperMD-hr-bg`. The mode forces `tabSize` 4.

### 5.4 Line classes

(verified: live unless noted; N, R, D are numbers)

| line class string (as emitted, sorted) | lines |
|---|---|
| `HyperMD-header HyperMD-header-N` | ATX heading line; the text line of a setext heading (N = 1..6) |
| `HyperMD-header-line HyperMD-header-line-N` | setext underline (`===` → 1, `---` → 2) |
| `HyperMD-quote HyperMD-quote-N` | blockquote line, N = nesting depth |
| `HyperMD-quote HyperMD-quote-N HyperMD-quote-lazy` | quote continuation line without a leading `>` (also seen on `$$` lines inside a quote) |
| `HyperMD-callout HyperMD-quote HyperMD-quote-N` | first line of a callout (`> [!type]…`) |
| `HyperMD-list-line HyperMD-list-line-D` | list item line, D = depth starting at 1, not capped |
| `… HyperMD-task-line` (appended, sorts last) | list line with a `[c]` task marker |
| `HyperMD-list-line HyperMD-list-line-D HyperMD-list-line-nobullet` | indented continuation line inside a list item |
| `HyperMD-codeblock HyperMD-codeblock-begin HyperMD-codeblock-begin-bg HyperMD-codeblock-bg` | opening fence |
| `HyperMD-codeblock HyperMD-codeblock-bg` | fenced code body line (also blank lines inside) |
| `HyperMD-codeblock HyperMD-codeblock-bg HyperMD-codeblock-end HyperMD-codeblock-end-bg` | closing fence |
| the three codeblock strings + `HyperMD-list-line [HyperMD-list-line-D] HyperMD-list-line-nobullet` | fenced block inside a list item |
| `HyperMD-math` | every line of a `$$` block, including the delimiter lines |
| `HyperMD-hr HyperMD-hr-bg` | thematic break |
| `HyperMD-footnote` | footnote / link-reference definition line, its indented continuation lines and blank lines directly after |
| `HyperMD-table-T HyperMD-table-row HyperMD-table-row-R` | table line; T = 1 (no leading pipe) or 2 (leading pipe); R = 0-based row index, the delimiter row is 1 |
| `… HyperMD-table-rtl` | table whose first row is right-to-left (verified: static only) |

Fenced code inside a blockquote does **not** get codeblock line classes; its text is tokenized as
`inline-code quote quote-N` (verified: live).

### 5.5 Token classes by construct

Each cell is the exact class string (already sorted); inside other constructs the context tokens of 5.6 are merged in.
(verified: live for every row unless marked)

**Frontmatter** (only when line 1 is exactly `---`; inner tokens come from the CM5 `yaml` mode plus `hmd-frontmatter`)

| text | classes |
|---|---|
| `---` delimiters | `def hmd-frontmatter` |
| key | `atom hmd-frontmatter` |
| `: `, `[`, `,`, `]`, list `- ` | `hmd-frontmatter meta` |
| plain value | `hmd-frontmatter` |
| other yaml tokens (quoted strings, numbers, keywords, comments) | `hmd-frontmatter <yaml token>` (inferred from the mode composition) |

**Headings**

| text | classes |
|---|---|
| `#`…`# ` including the space; setext underline | `formatting formatting-header formatting-header-N header header-N` |
| heading text | `header header-N` |

**Inline emphasis**

| text | classes |
|---|---|
| `*` / `_` opening | `em formatting formatting-em` |
| emphasised text | `em` |
| `*` / `_` closing | `em formatting formatting-em formatting-em-end` |
| `**` / `__` opening | `formatting formatting-strong strong` |
| strong text | `strong` |
| `**` / `__` closing | `formatting formatting-strong formatting-strong-end strong` |
| `***` opening | `em formatting formatting-em formatting-strong strong` |
| text inside `***` | `em strong` |
| `***` closing | `em formatting formatting-em formatting-em-end formatting-strong formatting-strong-end strong` |
| `~~` opening / text / closing | `formatting formatting-strikethrough strikethrough` / `strikethrough` / `formatting formatting-strikethrough formatting-strikethrough-end strikethrough` |
| `==` opening / text / closing | `formatting formatting-highlight highlight` / `highlight` / `formatting formatting-highlight formatting-highlight-end highlight` |
| coloured highlight | as above plus `highlight-<color>` on all three; the colour emoji directly after `==` is part of the opening token. Colours: `red`, `orange`, `yellow`, `green`, `blue`, `purple`, selected by a circle or square emoji of that colour |
| `` ` `` opening / code / closing | `formatting formatting-code inline-code` / `inline-code` / `formatting formatting-code formatting-code-end inline-code` |
| two trailing spaces (hard break) | alternating single-space tokens `trailing-space-a`, `trailing-space-b`; the last one is `trailing-space-new-line` |
| `\` of an escape | `formatting-escape hmd-escape-backslash` |
| escaped character | `escape hmd-escape-char` |

**Links, embeds, images**

| text | classes |
|---|---|
| `[[` | `formatting-link formatting-link-start` |
| wikilink target without alias | `hmd-internal-link` |
| target when an alias follows | `hmd-internal-link link-has-alias` |
| `\|` | `hmd-internal-link link-alias-pipe` |
| alias text | `hmd-internal-link link-alias` |
| `]]` | `formatting-link formatting-link-end` |
| `![[` | `formatting-embed formatting-link formatting-link-start` |
| embed target / target with alias / pipe / alias | `hmd-embed hmd-internal-link` / `hmd-embed hmd-internal-link link-has-alias` / `hmd-embed hmd-internal-link link-alias-pipe` / `hmd-embed hmd-internal-link link-alias` |
| `[` and `]` of `[text](url)`; `<` and `>` of an autolink | `formatting formatting-link link` |
| link text | `link` |
| `(` and `)` | `formatting formatting-link-string string url` |
| href including an optional title | `string url` |
| autolink URL inside `<…>` | `link url` |
| bare URL, `www.` host, e-mail address | `url` |
| `!` of an image | `formatting formatting-image image image-marker` |
| `[` and `]` of an image | `formatting formatting-image image image-alt-text link` |
| image alt text | `image image-alt-text link` |
| `[`/`]` around the label in `[text][label]` | `formatting formatting-link-string hmd-footref2 string url` |
| label in `[text][label]` | `hmd-footref2 string url` |
| brackets of `[text][]` | `formatting formatting-link hmd-barelink2 link` |
| text of `[text][]` | `hmd-barelink2 link` |
| text of a bare `[text]` shortcut reference | `hmd-barelink link` (verified: static table only) |

**Footnotes and definitions**

| text | classes |
|---|---|
| `[^` of a reference | `footref formatting formatting-link formatting-link-start hmd-barelink` |
| reference id | `footref hmd-barelink` |
| `]` of a reference | `footref formatting formatting-link formatting-link-end hmd-barelink` |
| `^[` of an inline footnote | `footref formatting-inline-footnote inline-footnote inline-footnote-start` |
| inline footnote text | `footref inline-footnote` |
| closing `]` | `footref formatting-inline-footnote inline-footnote inline-footnote-end` |
| `[^` / `[` and `]:` of a definition line | `formatting formatting-link hmd-barelink hmd-footnote link` |
| definition label | `hmd-barelink hmd-barelink hmd-footnote hmd-footnote link` (duplicates are real; DOM gets each class once) |
| URL of a link-reference definition | `hmd-footnote-url url` |
| its quoted title | `hmd-footnote-url-title` |

**Tags**

| text | classes |
|---|---|
| `#` | `formatting formatting-hashtag hashtag hashtag-begin meta tag-<id>` |
| tag body (last piece) | `hashtag hashtag-end meta tag-<id>` |
| intermediate piece when the tokenizer splits the body | `hashtag meta` |

`<id>` is the tag text (without `#`) with every character outside `[A-Za-z0-9_-]` removed, so `#nested/tag` gives
`tag-nestedtag`. When the body is split (observed at `_` in `#tag-with_chars`) the `#` token carries the id of the whole
tag (`tag-tag-with_chars`) and the final piece carries the id of that piece only (`tag-chars`). A `#` starts a tag only
at line start or after whitespace, never inside link text or image syntax, and only if the body contains a non-digit
(`#123` and `text#x` are plain text).

**Math**

| text | classes |
|---|---|
| opening `$` | `formatting formatting-math formatting-math-begin keyword math` |
| opening `$$` | `formatting formatting-math formatting-math-begin keyword math math-block` |
| body | CM5 `stex` tokens plus `math`: e.g. `math variable-2`, `math tag`, `math number`, plain `math` |
| closing `$` / `$$` | `formatting formatting-math formatting-math-end keyword math math-` (the trailing `math-` is a real token; DOM class `cm-math-`) |

Inline `$` opens math only if followed by a non-space, non-`$` character and a closing `$` exists that is not preceded
by whitespace or a backslash and not followed by a digit (`$5 and $6` is plain text). Inline math inside
em/strong/code/strikethrough/highlight also carries those tokens (verified: static).

**Comments**

| text | classes |
|---|---|
| opening `%%` | `comment comment-start formatting` |
| closing `%%` | `comment comment-end formatting` |
| comment text | `comment` |
| any construct inside a comment | its own classes plus `comment` |

**HTML** (tokens from the CM5 HTML/XML modes)

| text | classes |
|---|---|
| first `<` of an HTML run | `bracket hmd-html-begin tag` |
| tag name | `tag` |
| attribute name / value | `attribute` / `string` |
| other `<`, `</`, `>` | `bracket tag` |
| last `>` of the run | `bracket hmd-html-end tag` |
| `<!-- … -->` | `comment` |
| `<![CDATA[ … ]]>` | `atom` |
| `<?` … `?>` | `hmd-html-begin meta` … `hmd-html-end meta` |

The three rows above were observed for constructs that **start a line** (HTML-block state; the author's sample has them at
column 0). The mode has a second, separate path that was not exercised live (verified: static, condition only partly
traced): when a `<` token outside the HTML-block, code and link-href states is followed by `!` + capital letters, by
`![CDATA[`, or by `?`, the run up to `>`, `]]>` or `?>` respectively is emitted with `comment hmd-cdata-html` added to
the surrounding tokens. Cover both in the golden test before relying on either.

**Blockquotes and callouts**

| text | classes |
|---|---|
| each `>` with its following space | `formatting formatting-quote formatting-quote-N quote quote-N` (N = that marker's depth) |
| quote text | `quote quote-N` |
| `> [!type] ` including an optional `+`/`-` fold mark | `formatting formatting-quote formatting-quote-1 hmd-callout quote quote-1` |

**Lists and tasks**

| text | classes |
|---|---|
| indentation before a nested marker | `hmd-list-indent hmd-list-indent-K` (K = number of enclosing levels; usually depth − 1) |
| `- `, `* `, `+ ` | `formatting formatting-list formatting-list-ul list-L` |
| `1. `, `1) ` | `formatting formatting-list formatting-list-ol list-L` |
| item text | `list-L` |
| `[ ]` | `formatting formatting-task meta` |
| `[x]`, `[X]`, `[/]`, `[?]`, any other single character | `formatting formatting-task property` |

`L = ((depth − 1) mod 3) + 1`, so it cycles `list-1`, `list-2`, `list-3`, `list-1`… while the line class
`HyperMD-list-line-D` keeps counting. The task marker token excludes the following space, which belongs to the item text.
A heading inside a list item (`- # x`) yields the plain heading formatting token and `header header-N list-L` text.

**Code**

| text | classes |
|---|---|
| fence line, whole line including the info string | `formatting formatting-code-block hmd-codeblock` |
| fenced body | `hmd-codeblock` plus the inner CM5 mode's token: `hmd-codeblock keyword`, `def hmd-codeblock`, `hmd-codeblock string`, `comment hmd-codeblock`, `hmd-codeblock number`, `hmd-codeblock operator`, `hmd-codeblock variable-2`… |
| fenced body with no or unknown language | `hmd-codeblock` |
| indented code text | `hmd-indented-code inline-code` |

Inner token names are the CM5 legacy vocabulary: `keyword`, `atom`, `number`, `def`, `variable`, `variable-2`,
`variable-3`, `type`, `property`, `operator`, `comment`, `string`, `string-2`, `meta`, `qualifier`, `builtin`, `bracket`,
`tag`, `attribute`, `hr`, `link`, `error`, `punctuation` (inferred: standard CM5 set).

**Tables, rules, block ids**

| text | classes |
|---|---|
| outer `\|` of a row | `hmd-table-sep hmd-table-sep-dummy` |
| inner `\|` | `hmd-table-sep hmd-table-sep-C` (C = 0-based index of the column to its left) |
| cell content | ordinary inline tokens; plain text has no node |
| `---`, `***`, `___`, `* * *` | `hr` |
| `^block-id` at the end of a line | `blockid` |

### 5.6 Context tokens that combine with everything

Inline tokens accumulate the tokens of every enclosing construct, then get sorted (verified: live):

- inside a heading: `header header-N`; inside a quote: `quote quote-N`; inside a list item: `list-L`;
  inside strong/em/strikethrough/highlight/inline code: `strong`, `em`, `strikethrough`, `highlight`, `inline-code`;
  inside a comment: `comment`.
- Examples: bold in a quote → `quote quote-1 strong`; its opening marker → `formatting formatting-strong quote quote-1 strong`;
  a wikilink target in a list → `hmd-internal-link list-1`; a tag in a heading →
  `formatting formatting-hashtag hashtag hashtag-begin header header-1 meta tag-<id>`.
- Fence lines inside a list item add `list-L` (`formatting formatting-code-block hmd-codeblock list-1`).

Plugins therefore test with `includes`/word-boundary matches, never equality. HakDoc's tokenizer must emit the same
union so that, for example, a test for `/\bheader\b/` or `includes("hmd-codeblock")` behaves identically.

---

## 6. DOM contract of the editor (both Source mode and Live Preview)

### 6.1 Skeleton (verified: live)

```
div.workspace-leaf-content[data-type="markdown"][data-mode="source"]
  div.view-content
    div.markdown-source-view.cm-s-obsidian.mod-cm6   + state classes (6.2)   [dir="rtl" when RTL]
      div.cm-editor            (plus CodeMirror's generated theme classes)
        div.cm-announced[aria-live=polite]
        div.cm-scroller[tabindex=-1]
          div.cm-sizer                                  ← host-added wrapper
            div.inline-title[contenteditable=true]
            div.metadata-container[data-property-count]  (properties editor)
            div.cm-contentContainer                     ← host-added wrapper
              div.cm-gutters.cm-gutters-before           (only with line numbers)
              div.cm-content.cm-lineWrapping
          div.cm-layer.cm-layer-above.cm-cursorLayer
          div.cm-layer.cm-selectionLayer
```

`.cm-content` attributes: `contenteditable="true"`, `role="textbox"`, `aria-multiline="true"`, `spellcheck="true|false"`,
`autocorrect="on"`, `autocapitalize="on"`, `writingsuggestions="false"`, `translate="no"`, `data-language="hypermd"`,
inline style `tab-size: <tabSize>` (and a large `padding-bottom` for scroll-past-end).

Reading view for comparison: `div.markdown-reading-view > div.markdown-preview-view.markdown-rendered` with
`is-readable-line-width show-indentation-guide allow-fold-headings allow-fold-lists show-properties`.

### 6.2 State classes on `.markdown-source-view` (verified: live toggles)

| class | condition |
|---|---|
| `is-live-preview` | Live Preview (absent in Source mode) |
| `is-readable-line-width` | `readableLineLength` |
| `is-folding` | `foldHeading \|\| foldIndent` |
| `show-properties` | `propertiesInDocument === "visible"` |
| `is-rtl` (+ attribute `dir="rtl"`) | `rightToLeft`, or `body.mod-rtl` |
| any name from the note's `cssclasses` property | applied by `editMode.setCssClass(list)` (verified: static) |
| `node-insert-event` | transient animation marker; ignore |

Related `body` classes: `show-inline-title` (when `showInlineTitle`; without it `.inline-title` is `display: none`),
`show-view-header`, `show-ribbon`, `theme-dark`/`theme-light`.

### 6.3 Lines (verified: live)

- Every line is `div.cm-line` plus its line classes. Lines holding a cursor of any selection range also get
  **`cm-active`** (two cursors → two active lines). Stock CodeMirror's `cm-activeLine` is not used.
- Each line outside frontmatter has a `dir` attribute: `ltr`, `rtl`, or `auto` (blank line before any directional text;
  a blank line inherits the previous line's direction).
- List, quote and footnote-continuation lines get an inline style `text-indent: -Npx; padding-inline-start: Npx`
  (hanging indent measured from the marker width).
- With `showIndentGuide`, leading indentation is wrapped per indent unit in `span.cm-indent`; a partial unit is
  `span.cm-indent-spacing`. In list lines these sit inside the `span.cm-hmd-list-indent…`. Without the setting the
  spans are absent.
- Empty lines contain a single `<br>`.
- Widgets are surrounded by CodeMirror's `img.cm-widgetBuffer[aria-hidden=true]`.

### 6.4 Line numbers (verified: live)

With `showLineNumber`: `div.cm-gutters.cm-gutters-before` appears **inside `.cm-contentContainer`** before `.cm-content`,
containing one `div.cm-gutter.cm-lineNumbers` with `div.cm-gutterElement` children. No class is added to the container.
Fold indicators stay inline in the content (there is no fold gutter).

---

## 7. Live Preview

Live Preview is the same editor with extra decorations; Source mode shows exactly the section 5/6 DOM.

### 7.1 Reveal rule (verified: live + static)

- "Touched" means: the editor **has focus**, and some selection range `r` satisfies `r.from <= to && r.to >= from` for the
  construct's range `[from, to]` (inclusive: a caret directly before or after counts). A search-match highlight overlapping
  the range also counts. Without focus nothing is revealed.
- An extra state flag suppresses reveal right after a file is loaded until the first selection or user edit.
- While the mouse button is down (`livePreviewState.mousedown`), during IME composition, and while the tree does not yet
  cover the viewport, decorations are only mapped, not rebuilt.

### 7.2 Inline constructs

Hidden syntax is replaced by an **empty `<span contenteditable="false">`** widget (no class). Adjacent hidden tokens
merge into one widget. (verified: live)

| construct | not touched | reveal scope |
|---|---|---|
| `**`, `*`, `~~`, `==`, `` ` `` markers | hidden; content keeps `cm-strong` etc. | the contiguous run of styled tokens: from the outermost opening marker to its closing marker, **including every nested construct** (a caret anywhere in `**a `b` _c_ [[d]]**` reveals all markers of the run); other runs on the same line stay hidden |
| heading `#` marker | hidden unless the heading is only the marker | the **whole line** |
| `\` of an escape | hidden | the whole line |
| blockquote `>` (level 1) | kept, wrapped in `span.cm-transparent` | the whole line |
| blockquote `>` (deeper levels) | replaced by widget `span.cm-blockquote-border.cm-transparent` containing `>` | the whole line |
| `[[`, `]]`, `target\|` of a wikilink | hidden; visible text wrapped in `span.cm-underline[tabindex=-1][draggable=true]` inside the `cm-hmd-internal-link` span; a leading `#` of a same-note link is hidden | the link |
| unresolved wikilink | additional `span.is-unresolved` mark around the visible text | — |
| `[`, `](url)` of a markdown link | hidden; text in `span.cm-underline`; for external URLs an always-present widget `span.cm-formatting.cm-formatting-link-string.cm-string.cm-url.external-link` follows | the link |
| bare URL / e-mail / autolink | text wrapped in `span.cm-underline`; `<` `>` hidden | the link |
| footnote reference `[^1]`, inline footnote | shown as source with their classes | — |
| footnote / reference definition label | brackets hidden, label in `span.cm-underline` | the label |
| tags | no widget: the two spans `cm-hashtag-begin` and `cm-hashtag-end` are styled as a pill by CSS | — |
| `%%comment%%` | shown as source (`cm-comment`) | — |
| block id `^id` | shown (`cm-blockid`) | — |
| inline math `$…$` | replaced by `span.math` (MathJax CHTML output inside) | the math span |
| inline HTML | replaced by `span.cm-html-embed[tabindex=-1]` containing the sanitised DOM. Tags `script, style, link, meta, object, embed, webview` are never rendered | the HTML run |
| `- `, `* `, `+ ` bullet | kept; the marker character is wrapped in `span.list-bullet` (the space stays outside) | never hidden |
| ordered marker `1. ` | kept, wrapped in `span.list-number` | never hidden |
| task marker `- [c]` | list marker and `[c]` replaced by `label.task-list-label[contenteditable=false] > input.task-list-item-checkbox[type=checkbox][data-task="c"]` (checked unless `c` is a space) | the marker range only (caret at line start up to just after `]`), not the item text |
| image, `![alt](url)` or `![[image.png]]` | source hidden; widget `div.image-embed` (external URL) or `div.internal-embed.media-embed.image-embed.is-loaded` (vault file) with `div.image-wrapper > img` + `div.image-resize-corner`, and `div.embed-actions` | **not revealed by the caret or a selection** (verified: live): the widget always replaces the source. A separate host state reveals the source on demand and reserves the image's height with `div.cm-image-reveal-gap` / `span.cm-image-reveal-spacer` (verified: static; trigger not traced) |
| non-image embed `![[note]]` inside a line | replaced by `div.internal-embed…` (7.4) | the embed range: source shown **and** the widget kept, placed after it |
| fence lines of a normal code block | text hidden; the opening line additionally gets `span.code-block-flair[aria-label="Copy"]` showing the language display name (a copy icon when there is no language) | the **whole block** (any line) |

Task lines additionally get the attribute `data-task="<c>"` on the `.cm-line` (in Live Preview only) (verified: live).

### 7.3 Block widgets

Block widgets replace whole lines and appear as direct children of `.cm-content` instead of `.cm-line` elements. All
are `contenteditable="false"`. (verified: live)

| construct | widget root | inner structure | reveal |
|---|---|---|---|
| frontmatter (with properties visible or hidden) | empty `div[contenteditable=false]` | none; editing happens in `.metadata-container` above the content | not revealed by the caret; with `propertiesInDocument: "source"` the YAML stays as text |
| table | `div.cm-embed-block.cm-table-widget.markdown-rendered[dir]` | `div.table-wrapper > table.table-editor` with `div.table-cell-wrapper` in each cell, drag handles `div.table-col-drag-handle` / `div.table-row-drag-handle`, buttons `div.table-row-btn`, `div.table-col-btn` | never: cells are edited in place by a nested editor (`div.table-cell-wrapper` holding its own `.cm-editor`); `editor.activeCM` points at it |
| callout | `div.cm-embed-block.cm-callout[tabindex=-1]` | `div.markdown-rendered.show-indentation-guide > div.callout[data-callout][data-callout-fold][data-callout-metadata]` (`is-collapsible`, `is-collapsed`) with `div.callout-title > (div.callout-icon, div.callout-title-inner, div.callout-fold?)` and `div.callout-content`; then the edit button | touched → source lines |
| math block | `div.math.math-block.cm-embed-block` | MathJax output + edit button | touched → source lines, with the rendered block kept as a widget after the closing `$$` |
| code block with a registered processor | `div.cm-preview-code-block.cm-embed-block.markdown-rendered.cm-lang-<lang>[tabindex=-1]` | the processor's element, then the edit button. For plugin processors the element is `div.block-language-<lang>`; built-ins use their own class (e.g. `div.mermaid`) | touched → source lines |
| HTML block | `div.cm-html-embed.cm-embed-block[tabindex=-1]` | the sanitised DOM, then the edit button | touched → source lines |
| thematic break | `div.hr.cm-line` containing `<br><hr>` | — | touched → source |
| non-image embed alone on a line | `div.internal-embed…` (7.4), no `cm-embed-block` class | — | touched → the source line, with the widget as the next block after it (verified: live) |

Edit button, identical everywhere: `div.embed-actions > div.embed-action.edit-block-button[aria-label="Edit this block"]`
with an icon. Clicking it places the caret inside the block's source (which reveals it).

Code-block processor contract seen from the editor (verified: live with a probe processor): the processor is called with
`el` = `div.block-language-<lang>` already attached under the widget root, and a context whose keys are `docId`,
`sourcePath`, `frontmatter`, `promises`, `addChild`, `getSectionInfo`, `replace`, `replaceCode`, `containerEl`, `el`;
`ctx.getSectionInfo(el)` returns `{lineStart, lineEnd, text}` where `text` is the **whole document** and the lines are
the 0-based fence lines.

### 7.4 Embed widgets (verified: live)

- Note/heading/block embed: `div.internal-embed.markdown-embed.inline-embed.is-loaded[tabindex=-1][src][alt][contenteditable=false]`
  (+ `data-type="heading" | "block"` for sub-path embeds), children `div.embed-title.markdown-embed-title`,
  `div.markdown-embed-content > div.markdown-preview-view.markdown-rendered…`, `div.markdown-embed-link[aria-label="Open link"]`.
- Image embed: `div.internal-embed.media-embed.image-embed.is-loaded[src][alt]`, with `width`/`height` attributes copied
  from `|100` or `|50x60`; `no-hover-actions` when the image is small.

### 7.5 What is identical to Source mode

Line classes, token classes on visible text, fold indicators, indent guides, `cm-active`, hanging indents, direction
attributes and the gutter are unchanged. Themes therefore style both modes with the same selectors and scope Live
Preview rules under `.is-live-preview`.

---

## 8. Settings (`.obsidian/app.json`)

Missing keys take the defaults below (verified: static defaults table + live `vault.getConfig`). Changing a key fires
the vault `config-changed` event; editors react only to the keys listed here.

| key | default | effect on the editor |
|---|---|---|
| `tabSize` | `4` | `EditorState.tabSize`; `.cm-content` style `tab-size` |
| `useTab` | `true` | `indentUnit` = one tab when true; when false **always four spaces, regardless of `tabSize`** (verified: live with `tabSize: 2`) |
| `showLineNumber` | `false` | `gutters({fixed: false})` + a `gutterLineClass` marker computed from the selection + `lineNumbers()` (6.4). The marker gives the `.cm-gutterElement` of every line holding a selection **head** the class `cm-active` (verified: static, upgraded from inferred by the verifier) |
| `autoPairBrackets` | `true` | bracket closing for `(`, `[`, `{`, `'`, `"` |
| `autoPairMarkdown` | `true` | bracket closing for `*`, `_`, `` ` ``, and ```` ``` ```` |
| `smartIndentList` | `true` | list continuation on `Enter`, list-aware line moves, collapsing a pasted list marker (verified: static); automatic renumbering (inferred) |
| `foldHeading` | `true` | heading fold service |
| `foldIndent` | `true` | indent fold service |
| `showIndentGuide` | `true` | `span.cm-indent` wrappers |
| `rightToLeft` | `false` | `is-rtl`, `dir="rtl"`, editor direction |
| `spellcheck` | `true` | `spellcheck` attribute of `.cm-content` and of `.inline-title` |
| `livePreview` | `true` | initial `sourceMode = !livePreview` of each editor |
| `defaultViewMode` | `"source"` | initial `MarkdownView` mode: `"source"` or `"preview"` |
| `readableLineLength` | `true` | `is-readable-line-width` |
| `showInlineTitle` | `true` | `body.show-inline-title` |
| `propertiesInDocument` | `"visible"` | `"visible"` \| `"hidden"` \| `"source"` (7.3, 6.2) |
| `vimMode` | `false` | adds the Vim extension when `app.isVimEnabled()`. That method returns the `vimMode` config on desktop but, when `Platform.isMobile`, **ignores the config** and returns whether `localStorage` has a truthy `vim` item (verified: static) |
| `strictLineBreaks` | `false` | reading view only: the reading-view Markdown renderer's "single newline becomes a line break" option is set to `!strictLineBreaks` and the preview re-renders; the editor never reads it (verified: static) |
| `autoConvertHtml` | `true` | paste/drop data resolution, in order: (1) HTML that carries the host's own marker comment together with plain text → use the plain text; (2) a `text/markdown` item → inserted verbatim; (3) HTML → converted to Markdown **only if `autoConvertHtml`**, otherwise plain text (verified: static). The copy hook writes `text/markdown` plus, for selections of at most 1,000,000 characters, a `text/html` item that starts with that marker comment (its body is an HTML rendering of the selection (inferred)) |

All defaults in this table were re-checked against the defaults object in the bundle (verified: static). The same object
also holds `mobileToolbarCommands` (section 9.1) and `useMarkdownLinks: false` / `newLinkFormat: "shortest"`, which decide
the text produced by the editor's link-inserting actions (drop, paste of files, link suggestions); see the vault-format document.

Keys that trigger an editor reconfigure (verified: static): base level `useTab`, `tabSize`, `rightToLeft`, `spellcheck`,
`autoPairBrackets`, `autoPairMarkdown`, `smartIndentList`, `vimMode`; markdown level adds `showLineNumber`,
`showIndentGuide`, `foldHeading`, `foldIndent`, `propertiesInDocument`; the `MarkdownView` edit mode adds
`readableLineLength` (`updateReadableLineLength()`), and the view itself updates the inline title's `spellcheck`.
`livePreview` is not in any `config-changed` handler: the edit component reads it only in its constructor (the "default
editing mode"). Existing editors follow the setting because the **settings UI**, right after `setConfig("livePreview", v)`,
walks every leaf of type `markdown` and re-applies its view state with `state.source = !v`, which reaches
`setState` → `toggleSource()` (verified: static, made exact by the verifier). HakDoc's settings screen must do the same;
a `livePreview` change that arrives another way (for example `app.json` edited on disk) does not switch open editors.

Vim mode on a touch-first PWA is optional for HakDoc; if implemented it needs `window.CodeMirrorAdapter` and
`CodeMirror.Vim` because Vim-related plugins use those globals (inferred).

---

## 9. Commands and key bindings

### 9.1 `editor:*` commands on desktop

85 commands on macOS desktop (verified: live `app.commands.commands`; the verifier re-derived the same count from the static
registrations: 56 literal non-mobile ids + 6 heading levels + 6 highlight colours + 14 further table ids + 3 further focus
ids). `Mod` = Cmd on macOS, Ctrl elsewhere. Kind: `E` = `editorCallback`, `EC` = `editorCheckCallback`, `C` = `callback`,
`CC` = `checkCallback`. `R` = repeatable. All default hotkeys in this table were re-read from the static registrations;
only the search-and-replace hotkey depends on the platform. Flags seen statically: `editor:toggle-fold` has
`allowProperties`; `editor:fold-all` and `editor:unfold-all` have `allowPreview` and `allowProperties`. Many commands also
carry an undocumented `editorIsActive(editor)` predicate used only by the mobile toolbar to show an "active" state.

| id | default hotkey | kind |
|---|---|---|
| `editor:save-file` | `Mod+S` | CC |
| `editor:download-attachments` | | CC |
| `editor:follow-link` | `Alt+Enter` | CC |
| `editor:open-link-in-new-leaf` | `Mod+Enter` | CC |
| `editor:open-link-in-new-window` | `Mod+Alt+Shift+Enter` | CC (registered only where pop-out windows are possible; HakDoc should not register it) |
| `editor:open-link-in-new-split` | `Mod+Alt+Enter` | CC |
| `editor:focus-top`, `editor:focus-bottom`, `editor:focus-left`, `editor:focus-right` | | CC |
| `editor:rename-heading` | | EC |
| `editor:toggle-readable-line-length` | | C |
| `editor:toggle-line-numbers` | | C |
| `editor:toggle-source` | | CC |
| `editor:open-search` | `Mod+F` | CC |
| `editor:open-search-replace` | **macOS: `Mod+Alt+F`; every other platform: `Mod+H`** (verified: static, corrected by the verifier; the live dump was macOS-only) | CC |
| `editor:focus` | | CC |
| `editor:toggle-fold-properties` | | CC |
| `editor:toggle-fold` | | EC |
| `editor:fold-all`, `editor:unfold-all` | | EC |
| `editor:fold-less`, `editor:fold-more` | | E |
| `editor:insert-wikilink` | | E |
| `editor:insert-embed` | | E |
| `editor:insert-link` | `Mod+K` | E |
| `editor:insert-tag` | | E |
| `editor:set-heading` | | E |
| `editor:set-heading-0` … `editor:set-heading-6` | | E |
| `editor:toggle-bold` | `Mod+B` | E |
| `editor:toggle-italics` | `Mod+I` | E |
| `editor:toggle-strikethrough` | | E |
| `editor:toggle-highlight` | | E |
| `editor:toggle-highlight-red`, `-orange`, `-yellow`, `-green`, `-blue`, `-purple` | | E |
| `editor:toggle-code` | | E |
| `editor:toggle-inline-math` | | E |
| `editor:toggle-blockquote` | | EC |
| `editor:toggle-comments` | `Mod+/` | E |
| `editor:clear-formatting` | | EC |
| `editor:toggle-bullet-list` | | EC |
| `editor:toggle-numbered-list` | | EC |
| `editor:toggle-checklist-status` | `Mod+L` (registered with key `"l"`) | EC |
| `editor:cycle-list-checklist` | | EC |
| `editor:insert-callout` | | EC |
| `editor:insert-codeblock` | | EC |
| `editor:insert-horizontal-rule` | | E |
| `editor:insert-mathblock` | | E |
| `editor:insert-table` | | E |
| `editor:insert-footnote` | | E |
| `editor:indent-list`, `editor:unindent-list` | | E |
| `editor:swap-line-up`, `editor:swap-line-down` | | E, R |
| `editor:attach-file` | | E |
| `editor:delete-paragraph` | `Mod+D` | E, R |
| `editor:add-cursor-below`, `editor:add-cursor-above` | | EC, R |
| `editor:toggle-spellcheck` | | C |
| `editor:table-row-before`, `-row-after`, `-row-up`, `-row-down`, `-row-copy`, `-row-delete` | | EC |
| `editor:table-col-before`, `-col-after`, `-col-left`, `-col-right`, `-col-copy`, `-col-delete` | | EC |
| `editor:table-col-align-left`, `-col-align-center`, `-col-align-right` | | EC |
| `editor:context-menu` | | E |

Mobile-only ids (`mobileOnly: true`, or registered only in the mobile app) (verified: static). A phone/tablet client that
reports itself as mobile should register them because the default mobile toolbar and mobile plugins refer to them:
`editor:undo`, `editor:redo`, `editor:move-caret-up`, `editor:move-caret-down`, `editor:move-caret-left`,
`editor:move-caret-right`, `editor:go-start`, `editor:go-end`, `editor:toggle-keyboard`, `editor:configure-toolbar`,
`editor:cut`, `editor:copy`, `editor:paste`.

Default `mobileToolbarCommands` (verified: static): `editor:undo`, `editor:redo`, `editor:insert-wikilink`,
`editor:insert-embed`, `editor:insert-tag`, `editor:attach-file`, `editor:set-heading`, `editor:toggle-bold`,
`editor:toggle-italics`, `editor:toggle-strikethrough`, `editor:toggle-highlight`, `editor:toggle-code`,
`editor:toggle-blockquote`, `editor:toggle-comments`, `editor:insert-link`, `editor:toggle-bullet-list`,
`editor:toggle-numbered-list`, `editor:toggle-checklist-status`, `editor:indent-list`, `editor:unindent-list`,
`editor:configure-toolbar`.

Other default hotkeys that matter while editing (verified: live): `markdown:toggle-preview` `Mod+E`,
`markdown:add-metadata-property` `Mod+;`, `command-palette:open` `Mod+P`, `switcher:open` `Mod+O`,
`global-search:open` `Mod+Shift+F`, `app:go-back` `Mod+Alt+ArrowLeft`, `app:go-forward` `Mod+Alt+ArrowRight`,
`workspace:edit-file-title` `F2`.

Command hotkeys are matched by the app keymap (scopes) before CodeMirror sees the key, so they shadow CodeMirror
bindings on the same chord (e.g. `Mod+I`, `Mod+/`, `Mod+Enter`).

### 9.2 CodeMirror keymap inside the editor

(verified: live dump of the `keymap` facet, identities resolved against the module exports; full dump in
`.research/editor/keymap-live.txt`)

In precedence order:

1. High-precedence host bindings that exist in Live Preview for widgets, tables, properties and the inline title:
   `ArrowUp`, `ArrowRight`, `ArrowLeft`, `Enter`, `Tab`, `Escape`, `Space`, `Backspace`, `Delete`, `+`, `=`, `-`, `0`,
   then `ArrowUp` / `ArrowDown` with `Shift` variants. Their purpose was not traced individually (inferred grouping).
2. Local: suggest-popup guard on `ArrowUp`, `ArrowDown`, `Enter`, `Tab`; `Escape` clears highlights; `Enter` /
   `Shift-Enter` list continuation (when `smartIndentList`); `Tab` / `Shift-Tab` list indent/outdent.
3. Dynamic: close-brackets `Backspace`.
4. Base:
   - `Home`, `End`, and on macOS `Cmd-ArrowLeft` / `Cmd-ArrowRight`: host line-boundary movement that stops after a list
     marker first; `Shift` extends.
   - macOS `Alt-ArrowUp` / `Alt-ArrowDown`: move to the start/end of the current visual line block, or of the
     previous/next one when already there; `Shift` extends.
   - `Mod-]` / `Mod-[`: the host's list-aware indent/outdent (same functions as `exec('indentMore'|'indentLess')`).
   - `@codemirror/commands` `defaultKeymap` **minus** the bindings whose key is `Alt-ArrowUp`, `Shift-Alt-ArrowUp`,
     `Alt-ArrowDown`, `Shift-Alt-ArrowDown`, `Alt-l`, `Alt-v`, `Ctrl-m`.
   - `historyKeymap` (`Mod-z`, `Mod-y` / `Mod-Shift-z`, `Mod-u`, `Alt-u` / `Mod-Shift-u`), plus an explicit `Mod-Shift-z` redo.

Other base behaviour: multiple selections enabled; `Alt`+click adds a selection range; rectangular selection with
`Alt+Shift`+drag or middle button (not on Linux desktop); triple click selects whole lines; line wrapping always on;
the phrase for folded code is empty.

---

## 10. Risks and open points

- **Token grammar coverage.** Section 5 is derived from two sample notes (about 200 lines covering every construct listed)
  and from reading the mode. Rare paths are static-only or untested: `HyperMD-table-rtl`, `hmd-cdata-html`,
  `hmd-indent-in-quote`, bare `[text]` references, emoji (disabled), exact `hmd-list-indent-K` numbering in mixed
  ordered/unordered nesting (one observed case gave K = 2 at depth 2), token splitting inside tag bodies.
  Build a golden test: tokenize `.research/live/editor/vault/Sample.md` and `Sample2.md` and diff against
  `tree-source.json` / `tree2-source.json`.
- **Exact CodeMirror versions of 1.15.1** other than `view` (6.42–6.43) are bounded by export sets only. The pins in 1.2
  come from the `obsidian@1.16.0` typings' peer dependencies.
- **Inline reveal run boundaries**: verified for simple and nested runs; two runs that touch without a gap
  (`**a***b*`) and runs separated only by a link were not tested. The **image source reveal** trigger is not traced.
- **Templater's dependency on `CodeMirror.getMode(…, "hypermd")`** is now confirmed from its public 2.27.0 release
  (section 1.4), together with a harder requirement: `window.CodeMirror` must exist while `main.js` is being evaluated.
- **Kanban's dependency on the edit-component class chain** (section 3.6) was found by the verifier in its public 2.0.51
  release; it was not exercised against a running host, so the minimal member set the Kanban subclass touches after
  construction is a lower bound.
- **Not re-verified.** Everything marked (verified: live) in sections 5.4–5.6, 6, 7 and 9.2 group 1 rests on the author's
  dumps only; the verifier checked that every class name quoted there occurs in the bundle or stylesheet, not the
  structures or the reveal behaviour.
- **Vim** was not exercised live. **Table-cell sub-editor** internals (`activeCM`) were only read statically.
- **Mobile differences** (toolbar, `emulate-mobile`, iOS input handlers) come from static reading only; the live
  instance was macOS desktop.
- **Hanging-indent pixel values** depend on font metrics; only the mechanism is specified.
- The `editor-menu` section names in 3.4 are now the full set used by the edit component's menu builder and its two
  helper functions; sections added by the workspace's link/tag menu helpers are still not enumerated.
- The host bundle contains a second, private copy of the language package's `Language` / `LRLanguage` classes, used by an
  internal Lezer-based expression language (verified: static). It is not reachable through `require`, so it does not
  change the "one copy" rule for HakDoc, but "the host itself has exactly one copy" must not be assumed when reading the
  bundle.

## 11. Evidence index (git-ignored)

| path | content |
|---|---|
| `.research/live/editor/vault/Sample.md`, `Sample2.md` | the sample notes |
| `.research/live/editor/tree-source.json`, `tree2-source.json` | full Lezer tree dumps (name, range, text, both props) |
| `.research/live/editor/tree2-lines.txt` | per-line token classes of sample 2 |
| `.research/live/editor/dom-source.json` / `.txt` | `.cm-content` DOM in Source mode |
| `.research/live/editor/dom-lp.json` / `.txt` | `.cm-content` DOM in Live Preview |
| `.research/live/editor/reveal-out.json` | reveal probe (31 cursor placements) |
| `.research/live/editor/opts-out.json` | setting toggles → classes/DOM |
| `.research/live/editor/edapi-out.json` | `Editor` API behaviour run |
| `.research/live/editor/proc-out.json` | code-block processor, embeds, table widget DOM |
| `.research/live/editor/shot-source.png`, `shot-lp.png` | reference screenshots |
| `.research/editor/module-exports.json` | export names of every module handed to plugins |
| `.research/editor/npmcmp/` | npm-latest comparison (export and member shape diffs) |
| `.research/editor/editor-commands.txt`, `keymap-live.txt`, `shapes.json` | command list, keymap, object shapes |
| `.research/editor/app.pretty.js` | pretty-printed bundle used for static reading |

## Verification log

Independent second pass by a verifier who did not write this document. Method: static evidence only (no live instance was
started). Each bundle claim was located in the author's pretty-printed copy and then confirmed with a literal search in the
original `app.js`; minified symbols were resolved to package export names through the bundle's own module export tables
(scratch material in `.research/verify-editor/`, git-ignored). Typings claims were checked in `node_modules/obsidian/obsidian.d.ts`
(1.16.0). Plugin claims were checked in the public release files under `.research/plugins/`. Claims that rest only on the
author's live dumps are listed as such; they were not reproduced.

Status values: **confirmed**, **corrected** (old → new), **upgraded** (inferred → verified), **unverifiable** (by static means).

| # | claim (section) | status | how checked |
|---|---|---|---|
| 1 | `require` resolution order: alias table → primary table → fall-back (1.1) | confirmed | resolver expression in the plugin loader |
| 2 | primary table has 13 names; `@codemirror/text` is the state module object (1.1) | confirmed | table literal; both keys bound to the same symbol |
| 3 | deprecated alias table: 12 names and their targets (1.1) | confirmed | table literal |
| 4 | unknown module on mobile → notice + log + `null` (1.1) | corrected | old: HakDoc "is always in the mobile branch: return `null` after logging" → new: notice + `null` happens only under `body.emulate-mobile`; without `window.require` the fall-back returns `undefined` silently (code path verified; that real mobile apps are in that state is inferred) |
| 5 | plugin code is wrapped as `(function anonymous(require,module,exports){…})` (1.1) | confirmed | wrapper string literal; added `sourceURL` form and `module.exports.default \|\| module.exports` |
| 6 | language module exports four extra names (1.3) | confirmed | export table of the language module: 54 stock names + the four |
| 7 | `StringStream` constructor has 5 parameters and `hideFirstChars` (1.3) | confirmed, made exact | host constructor parameter list compared with the stock stream-parser package 6.0.0 in `.research/editor/npmcmp/` (stock: `string, tabSize, indentUnit, overrideIndent`, no `lineStart`) |
| 8 | `PluginField` shim shape on the view module (1.3) | confirmed | assignment after the module tables |
| 9 | `Prec.override/extend/fallback` aliases (1.3) | confirmed | three assignments |
| 10 | `Tree.prototype.iterate` accepts the legacy callback form and logs (1.3) | confirmed | patched method |
| 11 | `EditorView.EDIT_CONTEXT = false`; clipboard copy/paste hook facets exist (1.3) | confirmed | assignment; both facets used in the local extensions |
| 12 | `EditorState.prototype.tree` is a host patch (1.3) | corrected | old: host addition, semantics inferred → new: installed by the stock `Language` constructor; the same getter definition is present in stock `@codemirror/language` 6.13.1 in `.research/editor/npmcmp/` |
| 13 | script list and order in `index.html`; loaded before `app.js`; CM5 version 5.64.0; legacy modes lazy-loaded through a `getMode` hook (1.4) | confirmed | `index.html` (six deferred CodeMirror scripts in the listed order; `app.js` injected on `DOMContentLoaded`); version literal in `lib/codemirror/codemirror.js`; one-shot hook in the workspace code |
| 14 | markdown language = `StreamLanguage.define(CodeMirror.getMode({}, {name: "hypermd"}))`; MIME `text/x-hypermd` (1.4) | confirmed | three `define` calls and the `defineMIME` call |
| 15 | host sets `CodeMirror.modes.base = …yaml` "at startup" (1.4) | corrected | old: at startup → new: done in the enable hook of the core plugin that registers the `bases:*` commands |
| 16 | Templater layers a CM5 mode over `hypermd` and wraps it in `StreamLanguage.define` (1.4, was "from memory") | upgraded, extended | Templater 2.27.0 `main.js`; added: module-top-level use of `window.CodeMirror` (`defineMode`, `registerHelper`, `defineMIME`), its own `customOverlayMode`, `Prec.high`; `registerHelper` added to the required member list; Dataview and Kanban usage added |
| 17 | `posToOffset` / `offsetToPos` rules incl. no clamping of `ch` (2.1) | confirmed | the two helper functions, branch by branch |
| 18 | per-method semantics of `setValue`, `getLine`, `getRange`, `replaceSelection`, `replaceRange`, `getCursor` (unknown side → `null`), `setCursor` number form, `setSelection`, `getScrollInfo`, `scrollTo`, `scrollIntoView`, `undo`/`redo` on `cm`, `focus`/`blur`/`hasFocus` on `activeCM` (2.3) | confirmed | concrete and abstract editor classes |
| 19 | `setSelections` ignores `main` (2.3) | confirmed | method body; added that `head` is optional per range |
| 20 | `exec` map of 17 names (2.4) | corrected | old: `toggleFold` = `foldCode(view) \|\| unfoldCode(view)` → new: `unfoldCode(view) \|\| foldCode(view)`; the other 16 confirmed by resolving each symbol to its export; `goStart` and `foldAll` (5 s force-parse) bodies read; user-event names added |
| 21 | `transaction` step order; change positions relative to the old document, selections to the new one; `selections` beats `selection` (2.5) | confirmed | method body |
| 22 | `processLines` including the `ignoreEmpty` rules and the caret-at-column-0 special case (2.6) | confirmed | method and line iterator bodies |
| 23 | undocumented editor member list (2.7) | corrected | old: `addHighlights(ranges, cssClass, removeOthers?, unfold?)` → new: third argument replaces existing highlights of the **same** class; `getHighlightSelectionRanges` added; split between abstract and concrete class added |
| 24 | `MarkdownView` contract: `editor` getter, `sourceMode` shim `{cmEditor}`, `getMode`, `getState` keys, `setState`, `setViewData(clear)`, `toggleMode`, default mode fallback (3.1) | confirmed | class body; added `setMode` sequence, `canShowProperties`, `VIEW_TYPE` |
| 25 | `workspace.activeEditor` getter/setter, reset on leaf change, focus handler (3.3) | confirmed | accessors and `setActiveLeaf`; added `unsetActiveEditor` |
| 26 | editor-command gating and callback argument lists (3.3) | confirmed, made exact | command manager helper functions; added: `getMode()` is called on any active editor, `checkCallback` is assigned onto the command |
| 27 | `editor-change` / `editor-selection-change` arguments and conditions (3.4) | confirmed | `onUpdate` of the markdown edit component and the update listener |
| 28 | `editor-paste` / `editor-drop` arguments, `defaultPrevented` handling, external-data-only for drop (3.4) | confirmed | clipboard manager handlers |
| 29 | `editor-menu` fires after the host filled the menu; listed section names (3.4) | corrected | old: host fills → event → show, six section names "inferred as stable" → new: host items → event → `onMenu` hook → show; section list enumerated over the whole context-menu method of the base edit component and its two helper functions |
| 30 | no `codemirror` event; `registerCodeMirror` and `iterateCodeMirrors` are empty methods (3.4) | confirmed | both empty method bodies; neither name is in the typings |
| 31 | three fields from one factory with defaults `null`, `null`, `false`; `editorViewField === editorInfoField`; `livePreviewState` value `{mousedown}` (4.1) | confirmed | factory, export bindings, plugin definition |
| 32 | state extensions are `[local, Compartment.of(dynamic), base]` (4.2) | confirmed | `set` and `clear` of the edit component |
| 33 | contents of the local group (4.2) | corrected | old: one flat list → new: base-level and markdown-level parts in order; added scroll handler, `Prec.high` `ArrowUp`, iOS-only fix; `Tab`/`Shift-Tab` always handled, `Enter` only with `smartIndentList` |
| 34 | order of the dynamic group and position of `workspace.editorExtensions` (4.2) | confirmed, extended | `getDynamicExtensions` at the three class levels |
| 35 | contents and order of the base group; no `bracketMatching`, no stock active-line (4.2) | confirmed | the shared array, entry by entry; symbols resolved to exports |
| 36 | `registerEditorExtension` → push + `updateOptions`; unload removes; `updateOptions` no-op before layout-ready (4.2) | confirmed, extended | plugin and workspace methods; added: only `MarkdownView`s in leaves are reached |
| 37 | `set(data, true)` recreates the state and restores history on equal length; `set(data, false)` is a minimal diff with `userEvent: "set"` (4.2, 3.1) | confirmed | `set` body; added the extra field value, the 20-entry history cache and the first-call rule |
| 38 | `EditorSuggest`: 50 ms debounce, `typed` flag, focus check, four built-ins first, `trigger` return paths, `limit = 100`, `showSuggestions`, `close`, base-class members (4.3) | confirmed | update listener, suggest manager, both suggest classes |
| 39 | three fold services and their ranges; fold info shape and `lines` guard (4.5) | confirmed, extended | service bodies, `getFoldInfo`, `applyFoldInfo`; added storage key and save triggers |
| 40 | stream token → node name rules; `lineHighlighter` decorations; `ignoreSpellcheckToken` value (5.1, 5.2) | confirmed, extended | line parser, type interning function, highlighter plugin, facet literal; added `parse-next` mechanics, stream defaults, shared intern table, `CodeMirror.Pass` handling |
| 41 | three language variants, mode option defaults, token type overrides, forced `tabSize` 4 (5.3) | confirmed | the three `getMode` option objects, the defaults object, the override table, the token function |
| 42 | token grammar (5.4–5.6) | partly confirmed, mostly unverifiable | confirmed statically: link-type class table, tag id rule and tag start conditions, callout marker rule, table line-class template, `HyperMD-task-line` trigger, footnote URL/title classes, code-block-in-list line classes. Not re-run: every other row rests on the author's two sample dumps. Added the untested `hmd-cdata-html` path note |
| 43 | settings defaults, 19 rows (8) | confirmed, 4 changes | defaults object, key by key. `strictLineBreaks` and `autoConvertHtml` upgraded from inferred; `showLineNumber` marker upgraded (class `cm-active` on gutter elements); `vimMode` on mobile reads `localStorage` instead |
| 44 | keys that trigger an editor reconfigure; how `livePreview` is applied (8) | confirmed, made exact | key lists per class level; all three read sites of `livePreview`: constructor, debug info text, and the settings dropdown, which after `setConfig` re-applies `state.source` to every markdown leaf (the author's "applied through the view" is right; the mechanism is the settings UI, not a `config-changed` handler) |
| 45 | `editor:*` command ids, kinds, default hotkeys, mobile-only ids, default `mobileToolbarCommands` (9.1) | corrected | old: `editor:open-search-replace` = `Mod+Alt+F` → new: `Mod+Alt+F` on macOS, `Mod+H` elsewhere; count of 85 re-derived from the registrations and their loop arrays (6 heading levels, 6 colours, 15 table ids, 4 focus directions); other hotkeys, the 13 mobile ids and the toolbar default confirmed; pop-out-only registration noted |
| 46 | base keymap: `Home`/`End`, macOS bindings, `Mod-]`/`Mod-[`, `defaultKeymap` minus seven keys, history keymap plus `Mod-Shift-z` (9.2 group 4) | confirmed | keymap literal and exclusion set |
| 47 | reveal rule: focus required, after-load suppression flag, frozen while mouse down / composing / tree short (7.1) | confirmed | inline decoration plugin and the flag's state field |
| 48 | DOM skeleton, state classes, widget structures (6, 7.2–7.4) | unverifiable (identifiers only) | 52 quoted class/attribute names searched in `app.js` and `app.css`: all occur. Structure, nesting and reveal behaviour were not reproduced |
| 49 | version bounds and pins (1.2) | partly confirmed | typings peer deps and installed versions match the pins; `coveredMargins` absent, `activateHover` and `canUndoSelection` present in the bundle; the mapping of those names to release numbers was not re-checked (no changelog access used) |
| 50 | `editor-change` is not fired when a file load recreates the state (3.4, was inferred) | upgraded (host side) | `set` body: `setState` followed by effect-only dispatches; `editor-change` is triggered only from an update with `docChanged` |

Additions that had no counterpart in the original text (all verified: static):

- Section 3.5: ephemeral state keys (`cursor`, `focus`, `focusOnMobile`, `focusMetadata`, `scroll`, `line`, `startLoc`/`endLoc`,
  `subpath`, `rename`, `match`, `propertyMatches`) and their processing order.
- Section 3.6: the three-level edit-component class chain, its constructor signature, the markdown embed object, and the
  way Kanban extracts and subclasses the middle class through `app.embedRegistry.embedByExtension.md`.
- Section 3.2: `MarkdownEditView` / `MarkdownSubView` typings versus the 1.15.1 runtime (no such export); further component
  members.
- Section 3.3: `workspace.unsetActiveEditor`, the `getMode()` requirement on every `MarkdownFileInfo` owner, the command
  wrapper.
- Section 1.4: fence info strings fall back to `getMode(<info string>)`, which is how plugin-defined mode names highlight.
- Section 4.5: fold persistence in `localStorage`.

Still open after this pass: see section 10. No claim in sections 6 and 7 was contradicted by static evidence, but none of
their structural statements could be proven by it either.
