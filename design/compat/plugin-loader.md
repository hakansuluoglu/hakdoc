# Community-plugin loader contract and undocumented App internals

Reference version: Obsidian 1.15.1 desktop bundle. Scope: how the host discovers, evaluates, loads and
unloads community plugins, what the `Plugin` / `Component` base classes do, and the observable shape of the
undocumented `app.*` objects that plugins reach into.

## What implementers must do

1. Discover plugins by listing the **folders** of `<configDir>/plugins/`, parse each `manifest.json`, key the
   result by `manifest.id` (not by folder name) and add `dir` to the manifest. Enabled ids live in
   `<configDir>/community-plugins.json` (a JSON array, order = load order).
2. Evaluate `main.js` as the body of a sloppy-mode function with exactly three parameters named
   `require, module, exports`, called with `this === window`, with a `//# sourceURL=plugin:<id>` trailer.
   Take `module.exports.default` if truthy, otherwise `module.exports`, and construct it with `(app, manifest)`.
3. `require` must hand out the host's **own singletons** for `obsidian`, nine `@codemirror/*` ids (eight
   objects — `@codemirror/text` is the same object as `@codemirror/state`) and the three `@lezer/*` packages
   listed in §3.3, plus twelve legacy CodeMirror aliases. For every other id it must **return `undefined`
   without throwing** (mobile behaviour); Copilot passes about twenty Node ids to it at module scope and only
   survives because of that. (Templater and Kanban do not: see the corrected note at the end of §3.3.)
4. Load order is `new Plugin` → `plugins[id] = instance` → `await onload()` → inject `styles.css` →
   `onUserEnable()` (only for a user-initiated enable). At cold start all of that happens **before** the vault
   file tree is loaded and **before** the workspace layout exists; plugins defer with `workspace.onLayoutReady`.
5. Unload order is children (LIFO) → registered callbacks (LIFO) → `onunload()`. The stylesheet removal sits
   on that stack at the position where `loadCSS` ran, i.e. above everything registered during `onload` and
   below anything registered later (§4.5). Everything `Plugin.addX` / `registerX` does must be undone through
   that callback stack.
6. `loadData` / `saveData` read and write `<plugin dir>/data.json`, pretty-printed with two spaces, with no
   debouncing; a change to that file that the plugin did not write itself must call
   `onExternalSettingsChange()` (HakDoc: any write from another client or the server). Two adapter details
   decide whether this works: a read of a missing file must reject with an error whose `code` is `"ENOENT"`
   (otherwise `loadData()` yields `undefined` instead of `null`), and the write must store the modification
   time the client passes (otherwise every own save looks like an external change) (§4.7).
7. Present the **mobile** platform profile to plugins whenever Node/Electron is absent:
   `Platform.isDesktopApp === false`, `isMobileApp === true`, `isMobile === true`, `isDesktop === false`, no
   `window.require`, no `process`, adapter not an instance of `FileSystemAdapter` (§7.4).
8. Implement the internals in §6 with the exact property and method names given; the acceptance-set plugins
   read `app.plugins.plugins`, `app.plugins.enabledPlugins`, `app.plugins.getPlugin`, `app.commands`,
   `app.internalPlugins`, `app.setting`, `app.appId`, `app.loadLocalStorage` and `app.vault.getConfig` directly.
9. Two acceptance-set specifics found during verification. (a) `Plugin.registerCliHandler` and
   `app.cli.registerHandler` / `unregisterHandler` must exist: Templater's `onload` calls the former
   unconditionally (§5.3, §6.9). (b) Install Calendar through the registry, where it is id `calendar`
   (1.5.10); the newest GitHub release tag is a different build with id `calendar-beta` that reads
   `process.env` at run time (§7.3). What 1.5.10 needs from the internals is listed in §7.3.

## 1. Evidence and conventions

Every non-obvious statement carries one of these tags.

- **(live)** observed in an isolated Obsidian 1.15.1 instance (own profile, own scratch vault, driven over the
  DevTools protocol) using hand-written probe plugins. Raw results are in `.research/live/loader/out/`
  (`coldstart.json`, `shape1.json`, `shape2.json`, `s2.json` … `s12.json`), the probe plugins in
  `.research/live/loader/vault/.obsidian/plugins/`.
- **(static)** read from the 1.15.1 renderer bundle `app.js` (and `main.js` for the main process). The plugin
  host sits in one contiguous region of the bundle that starts at the definition of the evaluation wrapper.
  rea was used to confirm the identity of the analysed artifact; navigation inside the single minified file was
  done by string/offset search.
- **(plugins)** read from the current public release of an acceptance-set plugin (Dataview 0.5.68,
  Templater 2.27.0, Calendar 2.0.0-beta, Tasks 8.7.0, Kanban 2.0.51, Style Settings 1.0.9, Copilot 4.2.0),
  downloaded to `.research/loader/plugins-dl/`. Caveat found during verification: the Calendar build examined
  is the newest GitHub *release tag* (manifest id `calendar-beta`, version 2.0.0), which is **not** what the
  registry-driven installer of §2.5 installs. The registry entry is id `calendar`, and the manifest at the
  repo head says version 1.5.10; that build was checked separately (see §7.3). Registry ids of the
  acceptance set, as listed in the public `community-plugins.json` (verified: fetched): `dataview`,
  `templater-obsidian`, `calendar`, `obsidian-tasks-plugin`, `obsidian-kanban`, `obsidian-style-settings`,
  `copilot`. These are the keys under `app.plugins.plugins` that other plugins look up.
- **(typings)** from `node_modules/obsidian/obsidian.d.ts`. Note that the typings in this repo are **1.16.0**,
  one minor ahead of the observed app.
- **(inferred)** not directly observed. Everything about a *real* Capacitor mobile build is inferred: the
  analysed bundle only contains the desktop bootstrap plus the built-in "emulate mobile" mode.

"Mobile emulation" below means the desktop app after `app.emulateMobile(true)`; it is the closest observable
stand-in for mobile but differs from real mobile in two flags (§7.2).

## 2. Discovery

### 2.1 Locations

| What | Path | Notes |
|---|---|---|
| Plugin root | `<configDir>/plugins` | `app.plugins.getPluginFolder()` returns this vault-relative path (static) |
| One plugin | `<configDir>/plugins/<folder>/` | folder name is normally the id but does not have to be (live) |
| Manifest | `<folder>/manifest.json` | required |
| Code | `<folder>/main.js` | required at enable time, not at discovery time (live) |
| Stylesheet | `<folder>/styles.css` | optional |
| Settings | `<folder>/data.json` | created by the plugin through `saveData` |
| Enabled list | `<configDir>/community-plugins.json` | JSON array of ids |

`configDir` is `.obsidian` unless overridden per device through the localStorage key `<appId>-config`; an
override is accepted only if it starts with a dot, is not `.` and contains no path-illegal characters (static).

### 2.2 Manifest reading and validation

`loadManifests()` lists the plugin root, and for each **sub-folder** (files are ignored) calls
`readManifest(folderPath)` (static):

1. If `<folder>/manifest.json` does not exist, the folder is skipped silently.
2. The file is parsed as JSON; a parse error is logged with `console.error` and the folder is skipped.
3. Validation — the manifest is rejected (skipped silently) unless all of these hold:
   - `id` is a string matching `^[a-zA-Z0-9._-]+$`, is not `.`, `..` or `__proto__`, does not end with `.`,
     and is not a Windows reserved device name (`con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`,
     compared case-insensitively, alone or followed by a dot and anything);
   - `name` is a string;
   - `version`, `author` and `description` are each either absent/null or a string.
4. On success the host mutates the parsed object: `dir` is set to the vault-relative folder path
   (for example `.obsidian/plugins/dataview`), and `author` is replaced by `""` when it is missing or equals
   "obsidian" case-insensitively. All other fields, including unknown ones, are kept as they are (live).

Fields the host itself reads: `id`, `name`, `version`, `author`, `description`, `minAppVersion`,
`isDesktopOnly`, `authorUrl`, `fundingUrl`, `dir`.

Results are stored in `app.plugins.manifests`, keyed by `manifest.id`. When two folders declare the same id,
the folder whose name equals the id wins; otherwise the first one listed stays (static). A plugin whose folder
name differs from its id loads normally and gets the real folder in `manifest.dir` (live).

Not validated at discovery or at load time (live, with a probe declaring `minAppVersion: "99.0.0"` and no
`version`): `minAppVersion` and the presence of `version`. `minAppVersion` is only used by the
installer/updater to choose a release (§2.5).

### 2.3 Enabled list

- `community-plugins.json` is read once at startup. Anything that is not a JSON array is treated as `[]`.
  The array becomes the `Set` `app.plugins.enabledPlugins`; iteration order of the file is the load order
  (live).
- It is written as `JSON.stringify(Array.from(enabledPlugins), undefined, 2)` — two-space indentation, `[]`
  when empty, no trailing newline (live).
- Writes go through `requestSaveConfig`, a 1000 ms debounce that does not restart on repeated calls (static).
  One such write is scheduled at the end of every startup that loads plugins, so the file gets normalised.
- Ids stay in the set (and in the file) even when the plugin fails to load at startup or has no manifest;
  only an explicit disable removes them. Plugins test `app.plugins.enabledPlugins.has("<id>")` to detect each
  other (plugins: Kanban does this for Dataview and Tasks), so the set must reflect *intent*, not load success.

### 2.4 Restricted mode ("safe mode")

- The switch is per device, **not** in the vault: localStorage key `enable-plugin-<appId>` with value
  `"true"`, `"false"` or absent. `app.plugins.isEnabled()` is true only for the exact string `"true"` (static,
  live).
- Startup with at least one manifest present (static, live):
  - key absent → themes and snippets are switched off (`app.customCss.globallyDisable()`), a "do you trust the
    author of this vault" modal (`.modal.mod-trust-folder`) opens, and no plugin is loaded. Accepting calls
    `app.plugins.setEnable(true)` and opens the community-plugins settings tab; closing the modal in any way
    re-enables custom CSS.
  - key `"false"` → nothing is loaded, no modal.
  - key `"true"` → plugins load.
- With no manifests at all, startup returns before looking at the key.
- `setEnable(true)` stores `"true"` and enables every id in `enabledPlugins` in order (not user-initiated, so
  `onUserEnable` is not called). `setEnable(false)` stores `"false"` and unloads every loaded plugin without
  touching `enabledPlugins`.
- While restricted, `loadPlugin()` returns `undefined` immediately **without throwing**. `enablePlugin()` does
  not test the switch itself, so in restricted mode it still passes its own checks, fires `changed` and
  returns `true` although nothing was loaded, and `enablePluginAndSave()` consequently adds the id to
  `enabledPlugins` (static). The app's UI never calls these while restricted; a HakDoc UI or agent tool that
  does must check `isEnabled()` first rather than trust the boolean.
- There is also an enterprise policy layer that can allow-list plugin ids and versions; with no policy file it
  permits everything. HakDoc does not need it (static).

### 2.5 Install, update, uninstall (for the server-side installer)

All static.

- Registry: `https://raw.githubusercontent.com/obsidianmd/obsidian-releases/HEAD/community-plugins.json`
  (array of `{id, name, author, description, repo}`), plus `community-plugin-stats.json` and
  `community-plugin-deprecation.json` (map of id → array of blocked versions) in the same place.
- Release assets: `https://github.com/<repo>/releases/download/<version>/<file>` for `manifest.json`,
  `main.js` and `styles.css`. A missing `styles.css` is tolerated (only a failed-request error is swallowed);
  the other two are required. (Static: the URL builder concatenates the `https://github.com/` constant, the
  repo, `/releases/download/`, the version and the file name. The `<version>` segment is the bare version
  string, with no `v` prefix added.)
- Version choice: if the manifest at the repo head (`https://raw.githubusercontent.com/<repo>/HEAD/manifest.json`)
  has a `minAppVersion` above the running app version, `versions.json` at the repo head (map of plugin version →
  minimum app version) is consulted and the highest plugin version whose requirement is satisfied is chosen;
  if none fits, or the file cannot be fetched, the lookup yields no version.
- The downloaded manifest must parse, validate as in §2.2 and carry the requested id.
- Files are written in this order: `main.js`, then `styles.css` (or an existing one is deleted when the
  release has none), then `manifest.json` last. Target folder is the already-known `dir` of that id or
  `<plugin root>/<id>`.
- Before writing, if the id is not currently installed but the target folder already holds a `data.json`, it
  is renamed to `data.json.bak` (replacing an older backup).
- `main.js` is stored with any inline base64 source-map comment line removed and a marker line
  `/* nosourcemap */` appended.
- After writing, the manifest is re-read; if the plugin was loaded it is disabled and enabled again as a
  user-initiated enable.
- Uninstall: disable-and-save, delete the folder recursively, drop the entries from `manifests` and `updates`.
- Hard-coded refusals at enable time: versions listed in the deprecation file, `cmdr` below 0.5.4,
  `obsidian-image-toolkit` below 1.4.3, `settings-search` (any version), `better-pdf-plugin` 1.4.0. Each shows
  a notice and returns `false`.

## 3. Evaluation

### 3.1 The wrapper

The code of `main.js` becomes the body of a function expression whose head is exactly

```
(function anonymous(require,module,exports){
```

followed immediately (same line) by the plugin source, then a newline, the closing `})`, a newline, and a
`//# sourceURL=plugin:<id>` comment (static, live). Consequences that plugins observe (live):

- exactly three arguments; `arguments.length === 3`;
- `module` is a plain object with the single own key `exports`; `module.exports === exports` initially;
- the function is called as a plain call, so in sloppy mode `this === window`; the wrapper adds no
  `"use strict"` — strictness is whatever the bundle itself declares;
- the first source line shares line 1 with the wrapper head, so line numbers in stack traces equal the line
  numbers of `main.js`, and frames read `at anonymous (plugin:<id>:<line>:<col>)`;
- top-level `var`/function declarations stay local to the wrapper, but bare identifiers resolve against the
  global object. Kanban uses a bare `app.` (plugins), so `window.app` must exist before any plugin runs.

### 3.2 How the script text reaches the page

Two delivery paths exist in 1.15.1; both end with the same three-parameter function.

1. Script element (preferred on desktop; live). The host appends
   `<script src="<root><encodeURIComponent(appId)>/<encodeURIComponent(manifest.dir)>?id=<encodeURIComponent(id)>">`
   (plus `&debug=1` in debug mode) to `document.head`. The main process answers with `text/javascript`,
   `cache-control: no-cache`, whose body is a call to a page global named `__obsidianPluginScript` with two
   arguments — `document.currentScript` and the wrapped function of §3.1 — followed by the `sourceURL` trailer.
   The page global stores the function for that script element; on the element's `load` event the host takes
   it, removes the element, and continues. A syntax error surfaces as a window `error` event whose `filename`
   equals the script URL; the host captures it and rejects with that error (live: the notice path in §4.6 is
   taken and the error text is the parser message). If the element fires `error` (not served), the host falls
   back to path 2.
2. Text evaluation (fallback, and the only path where the script root is unavailable; static). The host reads
   `<dir>/main.js` through the adapter, strips inline base64 source-map comment lines unless the file ends
   with the `/* nosourcemap */` marker or debug mode is on, and evaluates wrapper + source + trailer with an
   indirect global `eval`.

Corrections and additions from verification (static, renderer bundle and main-process bundle):

- The id in the `sourceURL` trailer is passed through `encodeURIComponent` on **both** paths (the main process
  does it for path 1). For any id that passes the validation of §2.2 the encoding is the identity, so the
  observable trailer is `plugin:<id>` either way.
- Path 1 also strips inline base64 source-map comment lines (unless `debug` is in the query string); it is not
  specific to path 2.
- The script root is requested from the main process only when `Platform.isDesktopApp` is true. A real mobile
  build therefore **always uses path 2**; there the adapter is a `CapacitorAdapter` and the source is fetched
  through its `readByUrl(path)` method before falling back to `read(path)`. A plugin on mobile is thus
  evaluated with indirect `eval`, which is the behaviour HakDoc's "mobile profile" corresponds to.
- The main process only serves a script whose resolved path has the exact shape
  `<vault root>/<one segment>/plugins/<one segment>/main.js`, for a vault id it knows; anything else yields an
  empty response and the renderer falls back to path 2. HakDoc's endpoint should enforce the same shape
  (config dir, `plugins`, one folder, `main.js`) rather than accept an arbitrary path.
- When the script loads but never calls the page global, the promise rejects with either the captured
  window `error` or `Plugin script did not run: <url>`.

At the time the wrapped function is *invoked*, `document.currentScript` is `null` on both paths (live).

HakDoc recommendation (inferred): use path 1 with a server endpoint that returns the wrapped script. It needs
no `unsafe-eval` in the Content-Security-Policy, gives real file names in DevTools, and matches desktop
behaviour byte for byte. Keep path 2 as the test-harness fallback. Either choice is faithful to a shipped
host: desktop uses path 1, mobile uses path 2, and the function the plugin sees is identical.

### 3.3 What `require` resolves

The `require` passed to a plugin is a host closure, not Node's. Resolution order (static, live):

1. **Legacy aliases** — returns the modern module and logs a `console.error` naming the plugin and the
   deprecated package:

   | Requested id | Resolves to |
   |---|---|
   | `@codemirror/closebrackets` | `@codemirror/autocomplete` |
   | `@codemirror/comment`, `@codemirror/history` | `@codemirror/commands` |
   | `@codemirror/fold`, `@codemirror/highlight`, `@codemirror/matchbrackets`, `@codemirror/stream-parser` | `@codemirror/language` |
   | `@codemirror/gutter`, `@codemirror/panel`, `@codemirror/rectangular-selection`, `@codemirror/tooltip` | `@codemirror/view` |
   | `@codemirror/rangeset` | `@codemirror/state` |

2. **Provided modules** — returned silently, always the same object on every call and for every plugin:

   | Id | Own enumerable exports in 1.15.1 (live count) |
   |---|---|
   | `obsidian` | 160 (names in Appendix A) |
   | `@codemirror/autocomplete` | 30 |
   | `@codemirror/collab` | 6 |
   | `@codemirror/commands` | 115 |
   | `@codemirror/language` | 58 |
   | `@codemirror/lint` | 12 |
   | `@codemirror/search` | 19 |
   | `@codemirror/state` | 29 |
   | `@codemirror/text` | same object as `@codemirror/state` |
   | `@codemirror/view` | 52 = the package's 51 exports plus the host-added stub `PluginField` (static: the export table has 51 names; the stub is assigned onto the module object afterwards) |
   | `@lezer/common` | 13 |
   | `@lezer/highlight` | 8 |
   | `@lezer/lr` | 6 |

3. **Anything else**:

   | Host | Result |
   |---|---|
   | Desktop (Electron) | delegated to Node's `window.require`: built-ins and `electron` resolve; unknown ids throw `Cannot find module '<id>'` (live). `@codemirror/lang-markdown`, `@lezer/markdown`, `codemirror` and `moment` are **not** provided and throw (live). |
   | Desktop in mobile emulation | returns `null`, shows a notice `<plugin id> attempted to load NodeJS package: "<id>"` and logs an error — for every id not in tables 1–2, including `electron` and `fs` (live). |
   | Real mobile | The result is `undefined`, with no notice and no throw. (Static for the mechanism: the fallback helper returns "`window.require` as captured when the bundle was evaluated, AND-ed with its call", so when that global is absent the expression evaluates to `undefined` and nothing is called. Inferred only for the premise that a Capacitor web view has no `window.require`.) HakDoc: `window.require` must be absent **before** the loader module is evaluated if the same capture-once pattern is used. |

   The lookups in tables 1 and 2 are own-property tests, so ids such as `constructor` or `toString` fall
   through to row 3 like any unknown id (static).

Requirements that follow:

- The CodeMirror and Lezer objects handed to plugins must be the very instances the editor is built from.
  Facets, state fields, `instanceof` checks and `Prec` only work with a single copy.
- `require('obsidian')` is only available inside a plugin. A global `require('obsidian')` from the console
  fails on desktop (live); plugins that want the module elsewhere stash it themselves.
- `moment` is not requirable; it is `require('obsidian').moment` and `window.moment`, the same function (live).
- Compatibility patches the host applies to its CodeMirror copy before any plugin loads (static), worth
  mirroring for old plugins: `Prec.override`, `Prec.extend` and `Prec.fallback` exist as aliases of
  `Prec.highest`, `Prec.high` and `Prec.lowest`; `Tree.prototype.iterate` still accepts the old
  `enter(type, from, to)` / `leave(type, from, to)` callback signature (detected by callback arity > 1, with a
  logged warning); and the view module carries a stub `PluginField` object with `define`, `decorations`,
  `atomicRanges` and `scrollMargins`.

What the acceptance set requires (plugins):

| Plugin | Ids passed to `require` |
|---|---|
| Dataview | `obsidian`, `@codemirror/state`, `@codemirror/view`, `@codemirror/language` |
| Templater | `obsidian`, `@codemirror/language`, `@codemirror/state`; plus `util` and `child_process`, but only inside a helper's constructor and only when `Platform.isDesktop` is true |
| Calendar | `obsidian` (both the 2.0.0 beta and the stable 1.5.10) |
| Tasks | `obsidian`, `@codemirror/view` |
| Kanban | `obsidian`, `@codemirror/state`, `@codemirror/view`, `@codemirror/commands`. Its `electron`, `fs/promises` and `path` lookups do **not** go through the loader's `require`: they are member calls `<parameter>.require(...)` inside clipboard-paste functions (the parameter is inferred to be a window object), reached only behind `Platform.isDesktopApp` |
| Style Settings | `obsidian` |
| Copilot | `obsidian`, `@codemirror/view`, `@codemirror/state`, and about twenty Node ids (`path`, `fs`, `fs/promises`, `crypto`, `os`, `child_process`, `electron`, `util`, `events`, `async_hooks`, `buffer`, `net`, `url`, `readline`, `string_decoder`, `worker_threads`, `node:process`, `node:fs`, `node:path`, `node:os`) |

Corrected during verification (plugins: each call site was located and its enclosing scope read). The original
text said Templater, Kanban and Copilot all call `require` for Node modules at module evaluation. Only Copilot
does: its Node requires are module-scope statements of bundled modules (most inside the bundler's
lazy-initialiser wrappers, which the entry point's import chain runs; the bundle's own header comment states
that the desktop-only modules are statically imported and therefore evaluated on every platform). At those
call sites the values are only stored or handed to the bundler's interop helper; no module-scope site
dereferences the result (the few dereferencing sites are inside function bodies, or are code-generation
strings). So:

- a loader `require` that throws for unknown ids breaks **Copilot** during evaluation;
- **Templater** never calls `require` for a Node id as long as `Platform.isDesktop` is false; if that flag were
  true while `require("util")` yields `undefined`, the destructuring in that constructor throws a `TypeError`
  (and, per the original author's reading of the call chain — not executed — that happens during plugin
  load). This is the real reason for the `isDesktop: false` requirement in §7.4;
- **Kanban** is protected by `Platform.isDesktopApp` being false, the only gate found in front of those
  calls; the loader's `require` is irrelevant to it. (The receiver of its `.require(...)` calls is a function
  parameter that was not traced to its callers; that it is a window object is inferred.)

Limit of this check: for Copilot only the `require(...)` call sites themselves were examined. Later
module-scope code that uses the stored values (for example reading a property of a stored `undefined` while
another bundled module initialises) was not traced through 5.5 MB of bundle; the evidence that nothing of the
kind fails is indirect — the plugin declares `isDesktopOnly: false` and its header comment describes running
this same evaluation on mobile. The Copilot smoke test in a real browser remains the proof.

### 3.4 Choosing and constructing the plugin class

After the wrapped function returns (static, live):

1. `exportsObject = module.exports`, falling back to the original `exports` object if `module.exports` was
   set to something falsy.
2. `PluginClass = exportsObject.default`, or `module.exports` when there is no truthy `default`.
   A bundle that sets both `exports.default` and other named exports loads the default (live).
3. If `PluginClass` is falsy: error `Failed to load plugin <id>. No exports detected.` In practice an empty
   module leaves `module.exports` as `{}`, which is truthy, so the observed failure is the engine's
   "is not a constructor" `TypeError` (live).
4. `instance = new PluginClass(app, manifest)` — two arguments; `manifest` is the object from
   `app.plugins.manifests` including `dir`.
5. If `instance` is not an instance of the host's `Plugin` class: error `Failed to load plugin <id>` (live).
   The constructor has already run by then.

## 4. Lifecycle

### 4.1 Application start order

The parts that plugins can observe, in order (static; the plugin-visible state was confirmed live):

1. `App` is constructed: `embedRegistry` and `viewRegistry` (field initialisers, so they exist first), then
   `title`, `appId`, `keymap`, `scope`, `commands`, `hotkeyManager`, `dragManager`, `dom`, `customCss`,
   `shareReceiver`, `renderContext`, `secretStorage`, `cli`. `window.app` is assigned by the bootstrap as soon
   as the constructor returns; everything from step 2 on runs in an async continuation, so the global exists
   before any plugin code (static).
2. The vault object is created, the config dir override applied, and `app.json` + `appearance.json` are read
   into `vault.config`.
3. `workspace` (with `leftRibbon` and `rightRibbon`, but no splits yet), `fileManager`, `statusBar`,
   `metadataCache`, `metadataTypeManager`, `foldManager`, `internalPlugins`, `plugins`, `setting` are created.
4. Theme, accent, fonts are applied; loading of theme and snippets is started but not awaited.
5. `metadataTypeManager`, `secretStorage` and `hotkeyManager` load their files; core app commands register.
6. Core plugins are registered and enabled (awaited).
7. **`app.plugins.initialize()` runs and is awaited: every enabled community plugin is evaluated,
   constructed and has `onload` awaited, one after another, in file order.**
8. `vault.load()` scans the file tree. `create` events fire for every existing folder and file.
9. `metadataCache.initialize()`; `resolved` fires.
10. `workspace.loadLayout()` builds the splits, sets `layoutReady`, runs the layout-ready callbacks (§4.4).
11. Opening behaviour, URI hook, and the rest.

State seen from inside a plugin during a cold start (live):

| Moment | `workspace.layoutReady` | `vault.getFiles().length` | `workspace.rootSplit` | `workspace.activeLeaf` | `workspace.leftRibbon` | own `<style>` in head |
|---|---|---|---|---|---|---|
| module evaluation, constructor, whole of `onload` | `false` | `0` | `null` | `null` | present | no |
| `vault` `create` events for pre-existing files | `false` | growing | `null` | `null` | present | yes |
| `metadataCache` `resolved` (first) | `false` | all | `null` | `null` | present | yes |
| `onLayoutReady` callback | `true` | all | present | present | present | yes |

(Corrected: the original table said `rootSplit` is *undefined* before the layout loads. The probe only
recorded truthiness; the workspace class initialises `leftSplit`, `rightSplit`, `rootSplit` and
`floatingSplit` to `null` (static), so plugins comparing against `null` or using optional chaining both work.)

Event order after the plugin's `onload` on a cold start (live): `vault` `create` × N → `metadataCache`
`resolved` → `workspace` `active-leaf-change` → the plugin's `onLayoutReady` callback → `workspace`
`layout-change`.

Startup also arms a 3000 ms timer around each plugin; if `onload` has not settled by then, a sticky notice
"plugin is taking a long time" with a button that removes the id from the enabled list and reloads the app is
shown (desktop), or the same inside the loading screen (mobile) (static).

### 4.2 `app.plugins` operations

All static, with return values and side effects confirmed live.

| Method | Behaviour |
|---|---|
| `enablePlugin(id, userInitiated = false)` | Returns `false` if there is no manifest; if policy refuses (notice only when user-initiated); if a hard-coded block applies (notice); or, silently, if `manifest.isDesktopOnly` and the host is not the desktop app — checked in that order. Otherwise sets `loadingPluginId = id`, awaits `loadPlugin(id, userInitiated)`, resets `loadingPluginId` to `null`, fires `changed` (through the 0 ms debounce), returns `true`. Any exception → `loadingPluginId = null`, notice, `console.error("Plugin failure: " + id, error)`, returns `false`. It does **not** look at the restricted-mode switch: there `loadPlugin` returns `undefined` and the result is still `true` (§2.4). |
| `loadPlugin(id, userInitiated = false)` | See §4.3. Returns the instance; the existing instance if already loaded; `null` if no manifest; `undefined` in restricted mode. |
| `disablePlugin(id, userInitiated = false)` | Awaits `unloadPlugin`, fires `changed`. An exception from the unload shows a "failed to disable" notice and is logged. |
| `unloadPlugin(id, userInitiated = false)` | If loaded: sets `instance._userDisabled = userInitiated`, calls `instance.unload()` synchronously, then deletes `plugins[id]`. |
| `enablePluginAndSave(id)` | `enablePlugin(id, true)`; on `true` adds the id to `enabledPlugins` and schedules a save. Returns the boolean. |
| `disablePluginAndSave(id)` | Removes the id from `enabledPlugins`, schedules a save, then `disablePlugin(id, true)`. |
| `setEnable(flag)` | Restricted-mode switch, §2.4. |
| `getPlugin(id)` | Instance or `null`. |
| `getPluginManifest(id)` | Manifest or `null`. |
| `isEnabled()` | `true` when restricted mode is off. Takes no argument; it is not a per-plugin test. |
| `loadManifests()` / `loadManifest(dir)` / `readManifest(dir)` | Discovery, §2.2. |
| `installPlugin(repo, version, manifest)` / `uninstallPlugin(id)` / `checkForUpdates(silent)` | §2.5. |
| `saveConfig()` | Writes `community-plugins.json` now. |

Module code is re-read and re-evaluated on every enable; a disable/enable cycle produces a new instance
(live).

### 4.3 `loadPlugin` step by step

1. Stop if restricted mode is on; return the existing instance if there is one; return `null` without a
   manifest.
2. Obtain the wrapped function (§3.2) and build the `require` closure (§3.3).
3. Create `module`/`exports`, call the function, pick the class (§3.4), construct it.
4. `app.plugins.plugins[id] = instance` — **before** `onload` runs, so the plugin can already find itself and
   earlier plugins there (live).
5. `await instance.load()` — which awaits `onload()` (§5.2).
6. `await instance.loadCSS()` — the stylesheet is injected only **after** `onload` has settled (live).
7. If user-initiated: `instance.onUserEnable()` (not awaited).

### 4.4 Layout readiness

- `workspace.onLayoutReady(cb)`: if the layout is already ready, `cb` runs **synchronously inside the call**
  (live). Otherwise `{pluginId: app.plugins.loadingPluginId, callback}` is queued. Precisely (static): the
  test is "the queue `onLayoutReadyCallbacks` is `null`", not "`layoutReady` is true". The queue is set to
  `null` right after the `layout-ready` event has been dispatched and just before the drain starts, so a
  callback registered from a `layout-ready` listener (or anywhere else in the short window where `layoutReady`
  is already `true` but the queue still exists) is appended and drained with the rest, while a callback
  registered from inside a draining callback runs synchronously, i.e. *before* the callbacks still waiting in
  the queue.
- When the layout finishes loading (static): `layoutReady` becomes `true`; a debounced (10 ms)
  `layout-change` and a debounced (0 ms) active-leaf notification are scheduled; an undocumented workspace
  event `layout-ready` fires; then the queue is drained **in registration order, one callback per macrotask**
  (a zero-delay sleep precedes each). A callback that throws synchronously is logged and, when its plugin id
  is known, a "plugin error" notice names the plugin; a returned promise that rejects is only logged.
  The promise for the whole drain is kept on `workspace.layoutReadyCallbacksDone`.
- Only **visible** leaves have their real view built during layout load; the rest hold a deferred placeholder
  until shown or until `leaf.loadIfDeferred()` (public API, `leaf.isDeferred`). Plugins that iterate leaves of
  their own type must expect placeholders whose `view` is not their class.
- View types that are not registered (plugin disabled or failed) are shown through an "unknown view" placeholder
  that keeps the saved state and reports the original type from `getViewType()` (live). The workspace listens
  to the view registry: when a type is registered or unregistered, every non-deferred leaf of that type is
  rebuilt with the same view state, so the real view appears as soon as the plugin registers it, and falls back
  to the placeholder when the plugin goes away (static, live).

### 4.5 Stylesheet

`loadCSS()` (static, live): if `<dir>/styles.css` exists, its text goes into a new
`<style type="text/css">` element inserted into `document.head` **immediately before `app.customCss.styleEl`**
(the element that carries the theme). The removal is pushed on the plugin's callback stack. Head order is
therefore: application stylesheet, then plugin styles in load order, then the theme, then snippets — themes
and snippets override plugins at equal specificity. Because the callback is registered right after `onload`
settled, it is undone before everything the plugin registered **during `onload`**: the stylesheet is already
gone while those cleanup callbacks and `onunload` run (live).

Narrowed during verification (static: the removal is an ordinary entry pushed on the cleanup stack at the
moment `loadCSS` runs). Anything registered *after* that moment sits above it and is undone *before* the
stylesheet goes: registrations made in an `onLayoutReady` callback at cold start, in `onUserEnable`, in event
handlers, or in the continuation of an un-awaited promise started in `onload`. Do not special-case the
stylesheet as "always first"; implement it as a plain stack entry pushed at that point. A plugin without a
`styles.css` gets no entry at all, and no empty `<style>` element.

### 4.6 Failures

Observed with probe plugins (live). In every failing case `enablePlugin` returns `false`, a notice
`Failed to load plugin “<id>”` appears, and `console.error("Plugin failure: <id>", error)` is logged.

| Case | Error | State afterwards |
|---|---|---|
| `main.js` missing | adapter's not-found error | not in `plugins` |
| Syntax error | parser message | not in `plugins` |
| Module exports nothing | "is not a constructor" | not in `plugins` |
| Export is not a `Plugin` subclass | `Failed to load plugin <id>` | not in `plugins` (constructor did run) |
| Constructor throws | the thrown error | not in `plugins` |
| `onload` throws or rejects | the thrown error | **stays in `plugins[id]` with `_loaded === true`; commands and other registrations made before the throw remain active; stylesheet not injected** |

The last row is a real quirk: the half-loaded instance is not rolled back. A later `enablePlugin(id)` finds
the instance, does nothing and returns `true`; `disablePlugin(id)` runs the normal unload (callbacks, then
`onunload`) and removes it. `enablePluginAndSave` does not add a failed id to the enabled set, but an id that
fails during startup stays in the set and is retried at every start.

HakDoc deviation allowed by the design doc ("only that plugin is disabled, the error is visible in settings"):
on a failed `onload`, call `unload()` to roll back and delete the instance, keep the id in `enabledPlugins`,
and record the error on the manager for the settings UI. Keep the notice and the console line.

### 4.7 Plugin data

- `loadData()` → parsed content of `<manifest.dir>/data.json`. Missing file → `null`. Unparseable or empty
  file → `undefined` plus a logged "failed to read JSON" (live). The distinction is made on the rejection of
  the adapter's `read`: only an error whose `code` property equals `"ENOENT"` maps to `null`; every other
  failure, including a JSON syntax error, is logged with `console.error` and yields `undefined` (static).
  HakDoc's adapter must therefore reject reads of missing files with an error carrying `code: "ENOENT"` —
  plugins commonly write `Object.assign({}, DEFAULTS, await this.loadData())`, which works with either value,
  but the spurious console error on every first run would fail a "no errors on load" acceptance check.
- `loadData()` has one side effect (static): when the result is truthy **and** the plugin defines
  `onExternalSettingsChange`, it sets `_lastDataModifiedTime` to the file's current modification time
  (`adapter.stat(<dir>/data.json).mtime`, or 0 if the stat fails).
- `saveData(data)` → writes `JSON.stringify(data, undefined, 2)` immediately; no debounce, no trailing
  newline (live). `saveData(null)` writes the text `null`; `saveData(undefined)` writes an empty file (live).
  Write errors are swallowed silently (static). The write stamps the file with an explicit modification time
  that the plugin instance remembers in `_lastDataModifiedTime`.
- External change detection (static, live): the manager listens to the vault's low-level `raw` path event. For a
  path equal to `<plugin root>/<id>/data.json` of an id in `enabledPlugins` with a loaded instance, it calls the
  instance's `onConfigFileChange` (a 50 ms debounce). That handler does nothing unless the plugin defines
  `onExternalSettingsChange`; otherwise it compares the file's modification time with
  `_lastDataModifiedTime` and, if the file is newer, awaits `onExternalSettingsChange()` and then calls
  `settingTab.update()` if a tab is registered. A plugin's own `saveData` never triggers the callback; a write
  to the same file by anything else does (live). After every such check — whether or not the hook was called —
  `_lastDataModifiedTime` is overwritten with the modification time just read (static), so the same external
  write is reported once.
- Why the own write is silent (static): `saveData` takes `Date.now()`, stores it in `_lastDataModifiedTime`
  and passes the same number to the adapter as the write option `{mtime}`; the file's modification time then
  *equals* the remembered value and the strict "remembered < file" comparison fails. This only holds if the
  storage layer really records the supplied time. HakDoc: the write request must carry the client's `mtime`
  and the server must set it on the file (and report exactly that value in `stat` and in change
  notifications); if the server stamps its own clock instead, every `saveData` is followed by a bogus
  `onExternalSettingsChange()`.
- The path match uses the folder name as the id, so a plugin installed in a folder that differs from its id
  never receives the callback (static).
- HakDoc mapping (inferred): the server must broadcast changes under the config dir to clients, and the client
  must run this comparison with server-provided modification times; the originating client must not notify
  itself.

### 4.8 `onUserEnable`

Called only when `userInitiated` is true, i.e. through `enablePluginAndSave` or a reinstall of a loaded plugin
— not at startup and not when restricted mode is switched off (live). It runs after `onload` settled and after
the stylesheet was injected; with the layout already ready, a view registered in `onload` has already been
re-opened in existing leaves by then (live).

## 5. `Component` and `Plugin`

### 5.1 `Component`

Own state: `_loaded` (boolean), `_events` (array of cleanup callbacks), `_children` (array). All static, order
confirmed live.

| Member | Behaviour |
|---|---|
| `load()` | No-op when already loaded. Sets `_loaded`, calls `onload()`, then `load()` on a snapshot of the children. If `onload` or any child returned something truthy it returns a promise for all of them, otherwise `undefined`. |
| `unload()` | No-op when not loaded. Clears `_loaded`; pops and unloads children last-added-first; pops and calls cleanup callbacks last-registered-first; finally calls `onunload()`. No exception handling: a throwing callback aborts the rest. |
| `addChild(c)` | Appends; loads the child immediately if this component is loaded. Returns `c`. |
| `removeChild(c)` | If present: removes and unloads it. Returns `c`. |
| `register(cb)` | Pushes `cb` on the cleanup stack. |
| `registerEvent(ref)` | Registers `ref.e.offref(ref)`. An event ref is `{e, name, fn, ctx}`. |
| `registerDomEvent(el, type, cb, options)` | `addEventListener` now, matching `removeEventListener` on unload. |
| `registerScopeEvent(handler)` | Registers `handler.scope.unregister(handler)`. |
| `registerInterval(id)` | Registers `clearInterval(id)`; returns `id`. |

`Events` (base of most managers): listeners live in `_[name]` as arrays of refs; `on(name, fn, ctx)` returns
the ref; `off(name, fn)` removes every listener with that function (called without a function it removes
**all** listeners of that name); `offref(ref)` (a falsy ref is ignored); `trigger(name, ...args)`
calls a snapshot in registration order through `tryTrigger(ref, args)`, which rethrows listener exceptions
asynchronously so one bad listener cannot stop the others. The listener store is the own property `_`
(a plain object, name → array of refs), and an emptied array is deleted rather than kept (static).

### 5.2 `Plugin` construction and load

- Own properties after `super(app, manifest)` (live): `_loaded`, `_events`, `_children`,
  `_lastDataModifiedTime` (0), `settingTab` (`null`), `_userDisabled` (`false`), `onConfigFileChange`
  (debounced function), `app`, `manifest`.
- `Plugin.load()` overrides the base: it is `async`, sets `_loaded` **before** awaiting `onload()`, then calls
  `load()` on the children. So children added during `onload` are loaded at the moment of `addChild`, and the
  final pass is a no-op for them (live).
- Unload order observed (live): child added last → child added first → cleanup callbacks in reverse (stylesheet
  removal first among those registered during `onload`; see the narrowing in §4.5) → `onunload()`.
  `_loaded` is cleared **before** any of this runs (static), so a re-entrant `unload()` from a cleanup
  callback is a no-op, and if a callback throws, the instance is left not-loaded with the remaining callbacks
  still on the stack; a second `unload()` does nothing, so they are never run by the app.

### 5.3 Registration methods

Every method below pushes its undo on the cleanup stack. Signatures are the public ones; arities were
confirmed live.

| Method | What the host does | Undo |
|---|---|---|
| `addCommand(cmd)` | **Mutates** `cmd`: `id` becomes `<plugin id>:<id>`, `name` becomes `<plugin name>: <name>`. Passes it to `app.commands.addCommand`. Returns the same object. | `app.commands.removeCommand(cmd.id)` |
| `removeCommand(id)` | `app.commands.removeCommand(<plugin id>:<id>)`. | — |
| `addRibbonIcon(icon, title, callback)` | `app.workspace.leftRibbon.addRibbonItemButton("<plugin id>:<title>", icon, title, callback)`; returns the button, a `div.clickable-icon.side-dock-ribbon-action` with `aria-label` = title and a right-placed tooltip. | `leftRibbon.removeRibbonAction(id)` and detach the element |
| `addStatusBarItem()` | `app.statusBar.registerStatusBarItem()` creates `div.status-bar-item` at the end of the status bar; the plugin adds class `plugin-<id lower-cased>` where only the **first** character outside `[_a-zA-Z0-9-]` is replaced by `-`. Works in mobile mode too, where the bar is hidden by CSS (live). | detach |
| `addSettingTab(tab)` | Sets `plugin.settingTab = tab`; `app.setting.addSettingTab(tab)`. | `app.setting.removeSettingTab(tab)`; `settingTab = null` |
| `registerView(type, creator)` | `app.viewRegistry.registerView`. Throws `Attempting to register an existing view type "<type>"` on duplicates. | unregister; additionally, **only when the unload was user-initiated**, `app.workspace.detachLeavesOfType(type)` (live: leaves survive a non-user disable as placeholders) |
| `registerExtensions(exts, viewType)` | `app.viewRegistry.registerExtensions`. Throws `Attempting to register an existing file extension "<ext>"`. | unregister the extensions |
| `registerHoverLinkSource(id, info)` | `app.workspace.registerHoverLinkSource` → `workspace.hoverLinkSources[id] = info`, event `hover-link-sources-changed`. | unregister |
| `registerMarkdownPostProcessor(fn, sortOrder)` | Sets `fn.sortOrder = sortOrder`, appends to `MarkdownPreviewRenderer.postProcessors` and re-sorts ascending by `sortOrder` (missing counts as 0, stable). Fires workspace event `post-processor-change`. Returns `fn`. | remove, fire the event again |
| `registerMarkdownCodeBlockProcessor(lang, handler, sortOrder)` | Creates a post processor (below), registers it with `sortOrder`, then records `handler` in `MarkdownPreviewRenderer.codeBlockPostProcessors[lang]`. Throws `Code block postprocessor for language <lang> is already registered` on duplicates — after the post processor was already added. Fires `post-processor-change`. Returns the created post processor. | remove both, fire the event |
| `registerEditorExtension(ext)` | Pushes `ext` on `app.workspace.editorExtensions` and calls `app.workspace.updateOptions()`. | remove and `updateOptions()` |
| `registerEditorSuggest(suggest)` | Appends to `app.workspace.editorSuggest.suggests`. | `removeSuggest` (closes it first if it is the open one) |
| `registerObsidianProtocolHandler(action, handler)` | `app.workspace.protocolHandler.register`. Throws `Action "<action>" is already registered as a handler.` | unregister (only if the stored handler is this one) |
| `registerBasesView(id, registration)` | Forwards to the enabled core plugin `bases`; returns `false` when that is disabled. | deregister |
| `registerCliHandler(cmd, description, flags, handler)` | `app.cli.registerHandler(cmd, "[<plugin name>]: <description>", flags, handler)` — the description is prefixed with the manifest name in square brackets. Throws `Command "<cmd>" is already registered as a handler.` on duplicates. | `app.cli.unregisterHandler(cmd, handler)` (removes only if the stored handler is this one) |
| `registerCodeMirror(cb)` | Does nothing (CodeMirror 5 legacy). Not in the typings. | — |
| `registerGlobalFunc(fn)` | **Added during verification; not in the typings.** Adds a formula function object to the Bases expression-function registry under `fn.name` (lower-cased). | remove by name |
| `registerInstanceFunc(type, fn)` | **Added during verification; not in the typings.** Same registry, but as a method for values of the given Bases value class. | remove by type and name |

`registerGlobalFunc` and `registerInstanceFunc` exist on the 1.15.1 `Plugin` prototype (static) but are
undocumented and belong to Bases, which is out of scope for this release; no acceptance-set plugin calls
them (plugins: no occurrence in the seven bundles). HakDoc should still define both as methods that register
nothing and push a no-op cleanup, so that a plugin probing for them does not hit `undefined is not a function`.

Load-blocker found during verification (plugins): Templater 2.27.0 calls `this.registerCliHandler(...)`
unconditionally while it registers its commands, with the command id `templater:create-from-template`. A
`Plugin` base class without `registerCliHandler`, or an `app.cli` without `registerHandler`, makes Templater's
`onload` throw. The shape `app.cli` needs is in §6.9. Templater also calls `Plugin.removeCommand` (public
since 1.7.2) when template hotkeys are re-synchronised.

Details worth matching:

- **Post processors.** Built-in processors have no `sortOrder` except one at 100 (the syntax highlighter);
  at the time of observation the list held 11 unsorted built-ins, then plugin entries, then the one at 100
  (live). `registerPostProcessor` assigns `sortOrder` onto the function even when the argument is
  `undefined`, appends, and re-sorts the whole array with "missing counts as 0" (static). A code-block
  processor looks for **every** `code.language-<lang>` inside the rendered section, and for each one replaces
  the code element's parent (the `pre`) with `<div class="block-language-<lang>">` and calls
  `handler(source, div, ctx)`; any truthy return value is pushed to `ctx.promises`. `source` is the text of the
  code element with exactly one trailing newline removed (static). The `ctx` handed to the handler is the
  same object the post processor received, with `replaceCode` assigned onto it per code element. The `ctx` it passes has the keys `docId`, `sourcePath`, `frontmatter`, `promises`,
  `addChild`, `getSectionInfo`, `replace`, `replaceCode`, `containerEl`, `el` (live; the last five are beyond
  the public typings). In live preview the div sits inside
  `.cm-preview-code-block.cm-embed-block.markdown-rendered.cm-lang-<lang>` (live).
- **Editor extensions.** Each Markdown editor builds its dynamic extension list ending with a spread of
  `app.workspace.editorExtensions`, held in a compartment. `workspace.updateOptions()` does nothing until the
  layout is ready; afterwards it asks every Markdown view to reconfigure that compartment. The documented
  live-reconfiguration pattern therefore works by registering **an array**, mutating it in place later, and
  calling `app.workspace.updateOptions()` (static; Dataview and Templater call `updateOptions`, plugins).
- **Editor suggests.** `suggests` is tried in order and the first whose `trigger` returns a truthy value wins;
  four built-in suggests precede plugin ones (live; static: the manager's constructor adds exactly four, and
  the core plugin `slash-command` appends a fifth through the same `addSuggest` when it is enabled, which
  happens before community plugins load). Kanban reads `app.workspace.editorSuggest.suggests`
  (plugins).
- **Ribbon.** `leftRibbon.items` is an array of `{id, icon, title, callback, hidden, buttonEl}`. Removing an
  action only deletes `buttonEl` and `callback` from the entry so that order and hidden state persist (live:
  the entry is still listed after disable).

### 5.4 Commands

`app.commands.addCommand(cmd)` (static, live):

- If `cmd.mobileOnly` is set and the host is not in mobile mode, the command is **not** stored. The plugin
  still gets the mutated object back and still registers the removal.
- If `cmd.editorCallback` or `cmd.editorCheckCallback` is present, the host **assigns `cmd.checkCallback`**
  with a generated function and also stores the command in `app.commands.editorCommands`. The generated check
  resolves `workspace.activeEditor`; without one it reports "not available". It also refuses when the editor
  is in reading mode unless `cmd.allowPreview`, when focus is in the title or inline title, and when focus is
  inside the properties editor unless `cmd.allowProperties`. Otherwise it forwards to
  `editorCheckCallback(checking, editor, ctx)`, or calls `editorCallback(editor, ctx)` when not checking.
  `ctx` is the active `MarkdownView` (or other `MarkdownFileInfo`) (live).
- `cmd.showOnMobileToolbar` also puts it into `editorCommands`.
- The command is stored in `app.commands.commands[cmd.id]`; `cmd.hotkeys`, if any, are registered as default
  hotkeys under the full id; the manager fires `changed`.

Fields the host reads from a command object: `id`, `name`, `icon`, `mobileOnly`, `repeatable`, `hotkeys`,
`callback`, `checkCallback`, `editorCallback`, `editorCheckCallback`, and the undocumented
`showOnMobileToolbar`, `allowPreview`, `allowProperties`.

Execution: `checkCallback(false)` if a check callback exists, else `callback()`. Precedence on one object is
therefore editor variants (which overwrite `checkCallback`) → `checkCallback` → `callback`.

## 6. Undocumented internals

Method arities are given as `name/arity` and were read from the live objects (`shape1.json`, `shape2.json`).
"Uses" lists which acceptance-set plugins touch the member (plugins).

### 6.1 `app.plugins`

Own properties:

| Property | Shape |
|---|---|
| `manifests` | object, id → manifest (with `dir`) |
| `plugins` | object, id → loaded instance |
| `enabledPlugins` | `Set` of ids |
| `updates` | object, id → `{repo, version, manifest}` |
| `loadingPluginId` | id during an enable, otherwise `null`; absent as an own property until first set |
| `requestSaveConfig`, `didChange` | debounced functions (1000 ms, 0 ms) |
| `autoCheckForUpdates`, `lastUpdateCheck` | boolean, number |
| `app` | back-reference |

Methods: `loadManifests/0`, `loadManifest/1`, `readManifest/1`, `loadPlugin/1`, `unloadPlugin/1`,
`initialize/0`, `getPluginFolder/0`, `enablePlugin/1`, `disablePlugin/1`, `enablePluginAndSave/1`,
`disablePluginAndSave/1`, `uninstallPlugin/1`, `getPlugin/1`, `getPluginManifest/1`, `saveConfig/0`,
`clearEnabledPlugins/0`, `isEnabled/0`, `setEnable/1`, `checkForDeprecations/0`, `isDeprecated/1`,
`installPlugin/3`, `writePluginFiles/2`, `isInstalled/2`, `checkForUpdates/1`, `setAutomaticUpdateCheck/1`,
`onRaw/1`. It is an `Events` object with the single event `changed`.

Uses: `plugins[id]` (Dataview, Kanban, Style Settings — typically `app.plugins.plugins.dataview?.api`),
`enabledPlugins.has(id)` (Kanban), `getPlugin(id)` (Calendar, Kanban — to reach `periodic-notes` settings;
Calendar 1.5.10 also looks **itself** up with `getPlugin("calendar")`).

### 6.2 `app.commands`

Own: `commands` (object, full id → command), `editorCommands` (object, full id → command), `app`.
Methods: `addCommand/1`, `removeCommand/1`, `findCommand/1`, `listCommands/0`, `executeCommandById/2`,
`executeCommand/2`. Event: `changed`.

| Method | Behaviour (static, live) |
|---|---|
| `findCommand(id)` | `commands[id]`; `undefined` when unknown |
| `listCommands()` | Array of commands currently available: those without `checkCallback`, plus those whose `checkCallback(true)` is truthy. A throwing check is logged and excluded. Editor commands are absent while no editor is active (live). |
| `executeCommandById(id, event?)` | `false` for an unknown id, otherwise the result of `executeCommand` |
| `executeCommand(cmd, event?)` | Sets `app.lastEvent = event ?? null`, runs the command, returns `true`; if the command throws, logs `Command failed to execute: <id>` and returns `false`. **`true` does not mean the command did anything** — an editor command with no active editor still yields `true` (live). |
| `removeCommand(id)` | Drops default hotkeys for the id, deletes from both maps, fires `changed` |

Uses: `executeCommandById` (Copilot), `removeCommand` (Style Settings).

### 6.3 `app.setting`

The settings modal object; it exists from startup and is reused.

Relevant own properties: `isOpen`, `activeTab` (tab or `null`), `lastTabId` (string), `settingTabs` (array of
built-in tabs), `pluginTabs` (array holding **both** core-plugin and community-plugin tabs), `containerEl`,
`modalEl` (`div.modal.mod-settings.mod-sidebar-layout`), `contentEl`, `tabContainer`,
`corePluginTabContainer`, `communityPluginTabContainer`, `tabHeadersEl`, `tabContentContainer`.

| Method | Behaviour (static, live) |
|---|---|
| `open()` | Opens the modal; outside phone layout it re-opens the tab with `lastTabId`, or the first built-in tab |
| `close()` | Closes; the active tab's `hide()` is called and `activeTab` becomes `null`; `lastTabId` is kept |
| `openTabById(id)` | Looks in `settingTabs` then `pluginTabs`; opens and returns the tab, or returns `null` |
| `openTab(tab)` | Hides the previous tab (`hide()`), sets `activeTab` and `lastTabId`, marks `tab.navEl` with `is-active`, appends `tab.containerEl` to the content container, then calls `tab.renderTab()` — which calls `display()` for a classic plugin tab |
| `addSettingTab(tab)` | Creates `tab.navEl` if missing (`div.vertical-tab-nav-item.tappable` with `data-setting-id="<tab.id>"`, an optional icon, a title div, a chevron), calls **`tab.update()`**, indexes the tab for settings search, pushes it into `pluginTabs` (if it is a plugin tab) or `settingTabs`, re-sorts the plugin sections by name |
| `removeSettingTab(tab)` | Removes it from both arrays and the search index; closes it if active |

Built-in tab ids in 1.15.1 (live): `about`, `appearance`, `interface`, `editor`, `file`, `hotkeys`,
`keychain`, `plugins`, `community-plugins`.

A plugin's tab: `PluginSettingTab(app, plugin)` sets `app`, `setting` (= `app.setting`), `containerEl`
(detached `div.vertical-tab-content`), `plugin`, `name` (= manifest name), `id` (= manifest id), and the
bookkeeping arrays `settingItems`, `renderedItems`. Because `addSettingTab` calls `tab.update()`, the base
class must provide `update()`, `renderTab()`, `getSettingDefinitions()`, `getControlValue(key)` and
`setControlValue(key, value)`; in 1.15.1 the last two read and write `plugin.settings[key]` and call
`plugin.saveData(plugin.settings)` (static). `display()` is called on every activation; `hide()` when
switching away or closing (live).

Details added during verification (static, from the `SettingTab` base class and the modal):

- The base constructor also sets `navEl` to `null`; the modal fills it in `addSettingTab`.
- Base `update()` does: `settingItems = getSettingDefinitions()`, re-index for settings search,
  `setting.refreshSearch()`, `setting.refreshCurrentPage(this)`. Base `getSettingDefinitions()` returns `[]`.
- Base `renderTab()` calls the declarative renderer when `settingItems` is non-empty and **`display()`
  otherwise**. A classic plugin tab has no definitions, so its own `display()` runs. Base `display()` (for a
  tab that overrides neither) runs the declarative renderer; base `hide()` is empty.
- The host does not empty the tab's `containerEl` before `display()`; plugins do that themselves.
- Other base members: `getControlBinding(key)` (returns `{value, onChange}`), `refreshDomState()`,
  `getElementForDefinition(def)`, `getDefinitionForElement(el)`.
- "Is a plugin tab" is decided by `instanceof` against the two host classes — the core-plugin tab class and
  the exported `PluginSettingTab`. A tab object that merely extends `SettingTab` lands in `settingTabs` and
  in the built-in section of the sidebar. HakDoc's own built-in tabs must not extend `PluginSettingTab`.
- The sidebar order of plugin tabs is by `name`; the `pluginTabs` array itself stays in insertion order.
- On close, the active tab's `hide()` is wrapped in a try/catch that logs; on switching tabs it is not.

Uses: `app.setting.close()` (Copilot); the open-then-`openTabById(<plugin id>)` pair is the common idiom for
"open my settings".

### 6.4 `app.internalPlugins`

Own: `plugins` (object, core id → wrapper), `config` (object, core id → boolean, mirrors
`core-plugins.json`), `requestSaveConfig`, `app`. Methods: `getPluginById/1` (wrapper or `null`),
`getEnabledPluginById/1` (**the instance**, not the wrapper, or `null` when disabled or unknown),
`getEnabledPlugins/0` (array of wrappers), `loadPlugin/1`, `enable/0`, `saveConfig/0`, `onRaw/1`. Event:
`change`.

Wrapper (a `Component`): `instance`, `enabled` (boolean), `commands` (array), `views` (object, view type →
creator), `ribbonItems`, `mobileFileInfo`, `hasStatusBarItem`, `statusBarEl`, `settingTab`, `manager`, `app`;
methods `enable/1`, `disable/1`, `loadData/0`, `saveData/1`, `deleteData/0`, `registerViewType/2`,
`registerGlobalCommand/1`, `registerRibbonItem/3`, `registerStatusBarItem/0`, `addSettingTab/1`. Core plugin
data lives in `<configDir>/<core id>.json`.

Instance: always `id`, `name`, `description`, usually `defaultOn`, `app`, `plugin` (the wrapper), and for
configurable ones `options` (the parsed data file, `{}` by default).

Core ids present in 1.15.1 (live), with the ones enabled by default marked `*`: `file-explorer`*,
`global-search`*, `switcher`*, `graph`*, `backlink`*, `canvas`*, `outgoing-link`*, `tag-pane`*, `footnotes`,
`properties`*, `page-preview`*, `daily-notes`*, `templates`*, `note-composer`*, `command-palette`*,
`slash-command`, `editor-status`*, `bookmarks`*, `zk-prefixer`, `random-note`, `outline`*, `word-count`*,
`slides`, `audio-recorder`, `workspaces`, `file-recovery`*, `publish`, `sync`*, `bases`*, `webviewer`.

What plugins read (plugins):

- `internalPlugins.plugins["daily-notes"]` → `.enabled`, `.instance.options` (`format`, `folder`, `template`)
  — Kanban, Calendar 1.5.10 (which reaches the options through `getPluginById("daily-notes")`), and
  Templater through `getEnabledPluginById("daily-notes")`.
- `internalPlugins.plugins["templates"]` → `.enabled`, `.instance.options` (`folder`, `dateFormat`,
  `timeFormat`) — Kanban.
- `internalPlugins.getPluginById("global-search")` → `.instance.openGlobalSearch(query)` — Kanban.

The option key names above were first taken from those plugins' code; they are now confirmed against the app
bundle (static: the bodies of the two core-plugin classes were scanned for reads of `options`). `daily-notes`
reads `format`, `folder`, `template` and additionally `autorun`; `templates` reads `folder`, `dateFormat`,
`timeFormat`. In both, `options` starts as `{}` and is replaced in `onEnable` by the parsed
`<configDir>/<core id>.json` (or `{}` when that file is missing), so a key is `undefined` until the user
sets it — consumers apply their own defaults. Selected instance methods
seen live: `global-search` has `openGlobalSearch/1`, `getGlobalSearchQuery/0`; `daily-notes` has
`getDailyNote/1`, `getFolder/0`, `getFormat/0`, `iterateDailyNotes/1`; `templates` has `insertTemplate/1`,
`insertCurrentDate/1`, `insertCurrentTime/1`; `command-palette` has `getCommands/0`; `bookmarks` has
`getBookmarks/0`, `addItem/2`, `removeItem/1`, `openBookmark/3`; `workspaces` has `saveWorkspace/1`,
`loadWorkspace/1`, `deleteWorkspace/1`; `bases` has `registerView/2`, `deregisterView/1`. The full list per
core plugin is in `.research/live/loader/out/s12.json`.

### 6.5 `app.customCss`

A `Component`. Own: `styleEl` (the theme `<style type="text/css">`; plugin styles are inserted before it),
`extraStyleEls` (snippet style elements), `theme` (string, `""` for default), `themes` (object, name →
manifest), `oldThemes`, `snippets` (array of names), `enabledSnippets` (`Set`), `disabled` (boolean),
`csscache` (`Map`), `updates`. Methods include `setTheme/1`, `setCssEnabledStatus/2` (snippet name, flag),
`loadTheme/1`, `loadSnippets/0`, `readThemes/1`, `readSnippets/1`, `reloadTheme/0`, `isDarkMode/0`,
`getThemeFolder/0` (`<configDir>/themes`), `getSnippetsFolder/0` (`<configDir>/snippets`), `getThemePath/1`
(`<configDir>/themes/<name>/theme.css`), `getSnippetPath/1` (`<configDir>/snippets/<name>.css`),
`installTheme/2`, `removeTheme/1`, `isThemeInstalled/1`, `checkForUpdates/0`, `globallyDisable/0`,
`globallyEnable/0`, `setTranslucency/1`.

Related event that plugins depend on: workspace `css-change`. Style Settings both listens to it and triggers
it itself with an extra argument object carrying a `source` field, and scans `document.styleSheets`
(plugins) — so theme, snippet and plugin CSS must be real stylesheets in the document.

### 6.6 `app.hotkeyManager`

Own: `defaultKeys` (object, command id → array of `{modifiers, key}`), `baked`, `bakedHotkeys`, `bakedIds`.
User overrides are held privately; `customKeys` is a getter returning a **copy** (object, command id →
array). Methods: `getHotkeys/1` (user override or `undefined`), `setHotkeys/2`, `removeHotkeys/1`,
`getDefaultHotkeys/1`, `addDefaultHotkeys/2`, `removeDefaultHotkeys/1`, `printHotkeyForCommand/1`
(display string or `""`), `bake/0`, `save/0`, `load/0`, `onTrigger/2`. File: `<configDir>/hotkeys.json`,
same shape as `customKeys`; it is reloaded when it changes on disk. A user entry for a command id replaces
that command's defaults entirely. On a key event the first matching baked hotkey whose command executes
without throwing consumes the event; key repeats are ignored unless `repeatable` (static).

### 6.7 `app.viewRegistry` and `app.embedRegistry`

`viewRegistry`: `viewByType` (object, type → creator `(leaf) => View`), `typeByExtension` (object, extension
without dot → type). Methods `registerView/2`, `unregisterView/1`, `registerExtensions/2`,
`unregisterExtensions/1`, `registerViewWithExtensions/3`, `getViewCreatorByType/1`, `getTypeByExtension/1`,
`isExtensionRegistered/1`. Events: `view-registered` (type), `view-unregistered` (type),
`extensions-updated`. Duplicate registration throws (§5.3).

Built-in view types at startup (live): `markdown`, `image`, `audio`, `video`, `pdf`, `release-notes`,
`file-explorer`, `search`, `graph`, `localgraph`, `backlink`, `canvas`, `outgoing-link`, `tag`,
`all-properties`, `file-properties`, `bookmarks`, `outline`, `sync`, `bases`. Built-in extensions: `md`;
`bmp png jpg jpeg gif svg webp avif` → `image`; `mp3 wav m4a 3gp flac ogg oga opus` → `audio`;
`mp4 webm ogv mov mkv` → `video`; `pdf`; `canvas`; `base` → `bases`. HakDoc must not pre-register a type or
extension that an acceptance-set plugin registers, because the plugin's `onload` would throw.

`embedRegistry`: `embedByExtension` (object, extension → creator `(context, file, subpath) => component`).
Methods `registerExtension/2`, `registerExtensions/2`, `unregisterExtension/1`, `unregisterExtensions/1`,
`isExtensionRegistered/1`, `getEmbedCreator/1` (takes a file, returns creator or `null`). Duplicate
registration throws. Kanban reads `embedByExtension` (plugins).

### 6.8 `app.metadataTypeManager`

Own (live): `properties` (object, property key → `{name, widget}`), `assignedWidgets` (user-assigned types),
`registeredTypeWidgets` (object, widget type → `{type, icon, name(), validate/1, render/3}`, some with
`reservedKeys`; types: `aliases`, `checkbox`, `date`, `datetime`, `file`, `folder`, `multitext`, `property`,
`number`, `tags`, `text`). Methods: `getAllProperties/0`, `getPropertyInfo/1`, `getAssignedWidget/1`,
`getWidget/1`, `getTypeInfo/2` (returns `{expected, inferred}` widgets), `setType/2`, `unsetType/1`,
`load/0`, `save/0`. Event: `changed`. File: `<configDir>/types.json`, written as an object with a single
`types` key (static). Fresh-vault defaults (live): `aliases` → `aliases`, `cssclasses` → `multitext`,
`tags` → `tags`.

### 6.9 `app.dom`, `app.appId`, local storage, `app.isMobile`, `app.lastEvent`

- `app.dom`: `appContainerEl` (`div.app-container`), `horizontalMainContainerEl`
  (`div.horizontal-main-container`), `workspaceEl` (`div.workspace`), `statusBarEl` (`div.status-bar`) (live).
- `app.appId`: the vault id, 16 hex characters, assigned outside the vault by the host's vault registry
  (live). It prefixes per-vault localStorage keys and IndexedDB database names; Dataview names its cache
  database with it (plugins). HakDoc needs a stable per-vault id that is identical on every client.
- `app.loadLocalStorage(key)`: reads localStorage item `<appId>-<key>` and JSON-parses it; `null` when absent,
  empty or unparseable. `app.saveLocalStorage(key, value)`: stores `JSON.stringify(value)` under the same
  name; a **falsy** value (including `0`, `false`, `""`) removes the item instead (static, live). Uses:
  Templater, Tasks, Copilot.
- `app.isMobile`: boolean copied from `Platform.isMobile` at construction (static, live).
- `app.lastEvent`: the user event passed to the last `executeCommand`, else `null` (static, live).
- `app.statusBar`: `containerEl`, `registerStatusBarItem/0` (creates and returns a `div.status-bar-item`
  appended to `containerEl`) (static).
- `app.cli` (added during verification; static): `handlers`, a `Map` from command id to
  `{handler, description, flags}` (`flags` stored as `undefined` when `null` was passed);
  `registerHandler(cmd, description, flags, handler)`, which throws
  `Command "<cmd>" is already registered as a handler.` on a duplicate id;
  `unregisterHandler(cmd, handler?)`, which deletes the entry when no handler is given or the stored handler is
  the same function; `init()`, which installs the page global `window.handleCli`. HakDoc needs the map and
  the two methods (Templater, §5.3); dispatching CLI calls is optional.
- Other own properties present on `app` (live): `title`, `keymap`, `scope`, `dragManager`, `renderContext`,
  `secretStorage`, `cli`, `fileManager`, `foldManager`, `shareReceiver`, `appMenuBarManager` (desktop),
  `mobileToolbar`, `mobileNavbar`, `mobileTabSwitcher`, `mobileQuickActions` (objects in mobile mode, `null`
  on desktop), `nextFrameEvents`, `nextFrameTimer`. Kanban and Calendar touch `dragManager` and `foldManager`
  (plugins). For Calendar this splits by build: 1.5.10 uses only `foldManager` — `load(file)` returning the
  stored fold info or `null`, and `save(file, foldInfo)` — while `dragManager` appears only in the 2.0.0
  beta. `foldManager` persists per file in local storage under `<appId>-note-fold-<path>` and treats an info
  object with an empty `folds` array as "remove" (static).
- Notable `App` methods (live): `loadLocalStorage/1`, `saveLocalStorage/2`, `emulateMobile/1`,
  `getTheme/0`, `isDarkMode/0`, `changeTheme/1`, `getAccentColor/0`, `setAccentColor/1`, `openHelp/0`,
  `openWithDefaultApp/1`, `showInFolder/1`, `getObsidianUrl/1`, `nextFrame/1`, `isVimEnabled/0`,
  `getBaseFontSize/0`, `setBaseFontSize/1`.

### 6.10 `app.vault` configuration

- `vault.configDir`: string, `.obsidian` by default (public).
- `vault.config`: the merged content of `app.json` and `appearance.json` — only keys that differ from the
  defaults are present (a fresh vault had just `showRibbon`) (live). Static detail: the object is
  `appearance.json` overlaid by `app.json` (on a key present in both, `app.json` wins); the legacy key
  `editorFontFamily` is migrated to `textFontFamily`; and `showRibbon` is always materialised as an own key
  when the files do not have it — `false` if the config directory had to be created during this start,
  `true` otherwise. A save is scheduled right after this setup.
- `vault.getConfig(key)`: value from `config`, else the built-in default, else `undefined`; arrays and objects
  are returned as deep copies (static, live).
- `vault.setConfig(key, value)`: no-op when unchanged (strict identity, so re-passing the same mutated array
  or object is ignored); `undefined` deletes the key; schedules a save and fires
  vault event `config-changed` with the key (static). On save, appearance-related keys go to
  `appearance.json`, the rest to `app.json`. The appearance keys are exactly (static): `accentColor`, `theme`,
  `cssTheme`, `enabledCssSnippets`, `showViewHeader`, `showRibbon`, `nativeMenus`, `translucency`,
  `textFontFamily`, `interfaceFontFamily`, `monospaceFontFamily`, `baseFontSize`, `baseFontSizeAction`,
  `floatingNavigation`, `autoFullScreen`.
- Defaults (static): `alwaysUpdateLinks` false, `spellcheck` true, `readableLineLength` true,
  `strictLineBreaks` false, `propertiesInDocument` "visible", `showInlineTitle` true, `showViewHeader` true,
  `showRibbon` true, `floatingNavigation` true, `autoFullScreen` true, `mobileQuickRibbonItem` "",
  `useMarkdownLinks` false, `showUnsupportedFiles` false, `autoPairBrackets` true, `autoPairMarkdown` true,
  `smartIndentList` true, `foldHeading` true, `foldIndent` true, `showLineNumber` false, `showIndentGuide`
  true, `useTab` true, `tabSize` 4, `rightToLeft` false, `autoConvertHtml` true, `vimMode` false,
  `livePreview` true, `nativeMenus` null, `attachmentFolderPath` "/", `newFileLocation` "root",
  `newFileFolderPath` "/", `newLinkFormat` "shortest", `userIgnoreFilters` null, `focusNewTab` true,
  `defaultViewMode` "source", `promptDelete` true, `trashOption` "system", `deleteUnlinkedAttachments` "ask",
  `openBehavior` "", `uriCallbacks` false, `mobilePullAction` "command-palette:open",
  `settingsPopoutWindow` true, `hotkeys` {}, `theme` "system", `accentColor` "", `cssTheme` "",
  `enabledCssSnippets` [], `translucency` false, `textFontFamily` "", `interfaceFontFamily` "",
  `monospaceFontFamily` "", `baseFontSizeAction` false, `types` {}, plus `pdfExportSettings` and
  `mobileToolbarCommands`.
- Keys the acceptance set reads (plugins): `newFileLocation`, `openBehavior`, `vimMode` (Templater);
  `smartIndentList`, `useMarkdownLinks`, `useTab`, `rightToLeft` (Kanban); `userIgnoreFilters` (Copilot);
  `defaultViewMode` (Calendar 1.5.10).
- Other undocumented vault members (live): `readConfigJson/1`, `writeConfigJson/3`, `deleteConfigJson/1`,
  `getConfigFile/1` (`<configDir>/<name>.json`), `readPluginData/1`, `writePluginData/3`, `readJson/1`,
  `writeJson/3`, `exists/2`, `readRaw/1`, `getAvailablePath/2`, `getAvailablePathForAttachments/3`,
  `checkPath/1`, `setConfigDir/1`, `fileMap` (object, path → file). Vault event names registered at runtime:
  `create`, `modify`, `delete`, `rename`, `closed`, `unreadable`, `config-changed`, `raw`, `external-watch`.

### 6.11 `app.workspace`

Own properties (live): `leftSplit`, `rightSplit`, `rootSplit`, `floatingSplit`, `leftRibbon`, `rightRibbon`,
`activeLeaf`, `activeTabGroup`, `containerEl`, `layoutReady`, `onLayoutReadyCallbacks` (array until ready,
then `null`), `layoutReadyCallbacksDone`, `hoverLinkSources` (object, id → `{display, defaultMod}`),
`editorExtensions` (array), `editorSuggest` (`{suggests, currentSuggest}`), `protocolHandler`,
`recentFileTracker`, `lastActiveFile`, `undoHistory`, `scope`, `mobileFileInfos`,
`leftSidebarToggleButtonEl`, `rightSidebarToggleButtonEl`, and debounced helpers `requestSaveLayout`,
`requestResize`, `requestActiveLeafEvents`, `requestUpdateLayout`, `requestLayoutChangeEvents`.

- `activeLeaf`: the focused leaf or `null`; `null` during cold-start `onload` (live). Still read by Calendar.
- `activeEditor`: accessor. Returns the explicitly set editor owner if any, otherwise the active
  `MarkdownView`, otherwise `null`. Assigning a `MarkdownView` is ignored; other editor owners (embedded
  editors) can be assigned and cleared with `unsetActiveEditor(owner)` (static). Uses: Templater, Kanban.
- `leftSplit`, `rightSplit`: sidebars. Desktop: sidedock objects; mobile mode: drawer objects of a different
  class, so `instanceof WorkspaceSidedock` is false there (live). `leftSplit`, `rightSplit`, `rootSplit` and
  `floatingSplit` are **`null` until the layout is loaded** (corrected from "undefined": the class initialises
  all four to `null`; static). The mobile drawer class has **no runtime export** in 1.15.1 even though the
  1.16.0 typings declare `WorkspaceMobileDrawer` (Appendix A), so plugin code cannot `instanceof` it.
- `leftRibbon`: exists from workspace construction. `items`, `containerEl`
  (`div.workspace-ribbon.side-dock-ribbon.mod-primary`), `ribbonItemsEl` (`div.side-dock-actions`),
  `ribbonSettingEl` (`div.side-dock-settings`); methods `addRibbonItemButton/4`, `removeRibbonAction/1`,
  `makeRibbonItemButton/3`, `load/1`, `serialize/0`, `show/0`, `hide/0`.
- **`protocolHandler`** (singular): an `Events` object with `handlers`, a `Map` from action name to a single
  function receiving the parameter object (which includes `action`). Methods `register/2`, `unregister/2`,
  `dispatch/1`. In 1.15.1 there is **no** `workspace.protocolHandlers` property (live). Code written for
  older versions expects `workspace.protocolHandlers` to be that `Map`; exposing an alias getter is harmless.
  Built-in actions: `open`, `search`, `new`, `show-plugin`, `show-theme`, `show-release-notes`, `debug-info`,
  `publish-sites`, `sync-setup`, `vault-setup`, `hook-get-address`, `daily` (live). URLs are delivered through
  the page global `window.OBS_ACT(params)`. Static additions: `daily` is registered by the `daily-notes` core
  plugin only while that plugin is enabled, and the `zk-prefixer` core plugin (off by default, hence absent
  from the live list) registers a thirteenth action, `unique`, when enabled. Both core plugins also register a
  CLI handler under the same name through `registerCliHandler`.
- Undocumented members plugins use (plugins): `updateOptions/0` (Dataview, Templater), `requestSaveLayout/0`
  and `floatingSplit` (Kanban). `layoutReady` (Dataview, Calendar) is in fact public (typings:
  `layoutReady: boolean`). `updateOptions()` is a no-op while `layoutReady` is false; afterwards it calls
  `updateOptions()` on the view of every leaf that holds a Markdown view (static). Others present (live):
  `iterateCodeMirrors/1`, `getLeafById/1`, `getActiveFileView/0`, `getSideLeaf/2`,
  `ensureSideLeaf/3`, `getMostRecentLeaf/1`, `getRecentFiles/1`, `getLastOpenFiles/0`, `onLayoutChange/1`,
  `updateLayout/0`, `getLayout/0`, `setLayout/1`, `saveLayout/0`, `registerHoverLinkSource/2`,
  `registerEditorExtension/1`, `registerObsidianProtocolHandler/2` and their `unregister…` twins.
- Event names registered at runtime (live): `file-menu`, `files-menu`, `editor-menu`, `leaf-menu`,
  `tab-group-menu`, `markdown-viewport-menu`, `receive-text-menu`, `receive-files-menu`,
  `search:results-menu`, `file-open`, `active-leaf-change`, `layout-change`, `layout-ready`, `resize`,
  `css-change`, `quit`, `window-frame-change`, `hover-link`, `hover-link-sources-changed`, `quick-preview`,
  `editor-selection-change`, `post-processor-change`, `swipe`.
- Layout files: `<configDir>/workspace.json` on desktop, `<configDir>/workspace-mobile.json` in mobile mode
  (static, live).

### 6.12 `app.keymap` and `app.scope`

`app.keymap`: `rootScope`, `modifiers`, `windowScopes`; methods `pushScope/1`, `popScope/1`,
`getRootScope/0`, `hasModifier/1`, `matchModifiers/1`, `updateModifiers/1`, `onKeyEvent/1`. Static helpers on
the exported `Keymap` class (live): `isModifier`, `isModEvent`, `isMatch`, `getModifiers`, `compileModifiers`,
`decompileModifiers`, `isModifierKey`, `init`, `global`.

`app.scope` is the root `Scope`: `keys` (array of handlers), `parent`; methods `register/3`, `unregister/1`,
`handleKey/2`, `setTabFocusContainerEl/1`. A handler returned by `register` is
`{scope, modifiers, key, func}` where `modifiers` is the compiled string form (for example `Mod` becomes
`Meta` on macOS) or `null` for "any" (live). The hotkey manager installs one catch-all handler
(`modifiers: null, key: null`) on the root scope; that is how command hotkeys are dispatched.

## 7. Version and platform

### 7.1 `apiVersion` and `requireApiVersion`

- `apiVersion` is a string export equal to the running app version, `"1.15.1"` here (live).
- `requireApiVersion(v)` is true when the app version is **not lower** than `v`: `"1.15.1"` → true,
  `"1.15.2"` → false; an unparseable argument yields true (live).
- HakDoc must report the highest version whose API surface it actually implements, never more: plugins use
  this call to switch on newer code paths, and the installer uses the same number against `minAppVersion`
  (§2.5). Highest `minAppVersion` in the acceptance set today: Tasks 1.13.1, Templater 1.13.0, Copilot 1.11.4
  (plugins).

### 7.2 `Platform`

One shared mutable object. Besides the documented flags it carries the getters `canExportPdf`,
`canPopoutWindow`, `canStackTabs`, `canSplit`, `canDisplayRibbon`, `canPinSidebar`, `canOpenExternalFiles`,
`canUseSystemTrash` and the fields `supportsIndexedDb`, `mobileSoftKeyboardVisible`, `hasPhysicalKeyboard`,
`hasHaptics`, `version`, `build`, `manufacturer`, `model`, `osName`, `osVersion`, `deviceName`,
`resourcePathPrefix` (live).

How the flags are computed (static unless noted):

| Flag | Rule |
|---|---|
| `isMacOS`, `isWin`, `isLinux` | From `process.platform` when a `process` global exists; otherwise from `navigator.userAgent` containing `Win`, `Mac`, or `X11`/`Linux`. iPhones and iPads count as macOS (typings). |
| `isSafari` | User agent mentions Safari and neither Chrome nor Android |
| `isDesktopApp`, `isDesktop`, `hasPhysicalKeyboard` | Set to true by the Electron bootstrap; false otherwise |
| `isMobileApp`, `isIosApp`, `isAndroidApp` | Set by the Capacitor bootstrap (inferred; not in this bundle) |
| `isMobile` | True on the mobile app, or in emulation |
| `isPhone`, `isTablet` | Only maintained in mobile mode: tablet when the media query `(min-width: 600px) and (min-height: 600px)` matches, phone otherwise; re-evaluated on change (10 ms debounce) but frozen while the soft keyboard is visible. Both false on desktop (live). |
| `canSplit`, `canStackTabs`, `canDisplayRibbon` | not phone |
| `canPinSidebar` | mobile and not phone |
| `canPopoutWindow`, `canOpenExternalFiles` | desktop app and desktop UI |
| `canExportPdf` | desktop app or mobile app |
| `canUseSystemTrash` | not the Android app |

Observed values (live):

| Flag | Desktop | Desktop in mobile emulation (wide window) | Real mobile (typings/inferred) |
|---|---|---|---|
| `isDesktopApp` | true | **true** | false |
| `isMobileApp` | false | **false** | true |
| `isDesktop` | true | false | false |
| `isMobile` | false | true | true |
| `isIosApp` | false | true (copied from `isMacOS`) | true on iOS |
| `isAndroidApp` | false | false | true on Android |
| `isPhone` / `isTablet` | false / false | false / true | by screen size |
| `hasPhysicalKeyboard` | true | false | queried from the device |

Body classes that go with it (live): always `obsidian-app` and one of `mod-macos` / `mod-windows` /
`mod-linux`; mobile mode adds `is-mobile` and `is-phone` or `is-tablet` (emulation also `emulate-mobile`).

In mobile mode (emulation, live): `app.mobileToolbar`, `mobileNavbar`, `mobileTabSwitcher`,
`mobileQuickActions` are objects; commands with `mobileOnly` are registered; the status bar element exists but
is not displayed; the sidebars are drawers (`.workspace-drawer.mod-left` / `.mod-right`) and the workspace
container's children are just left drawer, root split, right drawer; the layout is persisted to
`workspace-mobile.json`.

### 7.3 What plugins feature-test

From the acceptance-set bundles (plugins):

| Test | Who | What it gates |
|---|---|---|
| `Platform.isDesktopApp` | Copilot (`isDesktopApp && !isMobile` is its single "Node runtime available" gate), Kanban (Electron clipboard), Templater | Node/Electron code paths |
| `Platform.isDesktop` | **Templater — the gate for destructuring `require("util")` and `require("child_process")` in the constructor of its system-command helper, which its user-functions container constructs eagerly** (the chain from there up to `onload` was read, not executed) | Node code paths |
| `Platform.isMobile` | Copilot, Kanban, Templater | UI variants and disabling desktop features. (`isMobile` hits in Tasks, Dataview and Calendar belong to bundled UI libraries or were not traced to `Platform`.) |
| `Platform.isPhone` | Kanban | flatter menus |
| `Platform.isMacOS`, `isWin`, `isIosApp` | Copilot, Dataview | key labels, path handling |
| `adapter instanceof FileSystemAdapter` then `getBasePath()` | Templater, Copilot | absolute paths, working directory |
| `window.require` | Templater (user scripts get `window.require && window.require(id)`) | Node modules in user scripts |
| `typeof process` / bare `process.*` | Copilot (ships its own stub: "mobile has no `process` global"), Calendar 2.0.0 beta only (1.5.10 has none; see the table below) | environment checks |
| `window.CodeMirror` (`defineMode`, `getMode`, `startState`, `customOverlayMode`) | Templater, Dataview | legacy CodeMirror 5 syntax modes |
| `window.moment`, `window.app` | Tasks, Calendar, Kanban, Dataview | globals |

Globals present on desktop and absent on mobile: `window.require`, `window.module`, `process`, `global`,
`Buffer`, `window.electron`, `window.electronWindow` (desktop: live; mobile: inferred, and for `process`
confirmed by Copilot's own stub). `window.Capacitor` is an object even on desktop (live), so it is not a
usable discriminator.

`process` usage per bundle, checked during verification (plugins: every occurrence of `typeof process` and
`process.<member>` was listed):

| Plugin | Unguarded `process` reads | Consequence on a host without `process` |
|---|---|---|
| Calendar 2.0.0 (`calendar-beta`, the GitHub pre-release) | sixteen `process.env.NODE_ENV` reads inside the bundled popper library's functions (none at module scope); one guarded `typeof process` at module scope | `onload` is unaffected; the first popover that gets positioned throws a `ReferenceError` |
| Calendar 1.5.10 (`calendar`, what the registry installs; fetched from the public release for this check) | none; it requires only `obsidian` | none |
| Templater | one `process.env`, inside the system-command function that returns early when the Node helper was never created | none under the §7.4 profile |
| Kanban | one `process.platform`, inside the Electron clipboard helper behind `Platform.isDesktopApp`; one guarded `typeof process` | none under the §7.4 profile |
| Tasks | two `typeof process` guards; two `process.nextTick` references inside a bundled event-emitter library, reachable only when its `typeof process` feature flag is true (otherwise that option throws its own "not supported" error) | none |
| Dataview, Style Settings | none | none |
| Copilot | many, at module scope — the bundle starts with its own minimal `process` stub (a wrapper-local `var`, used only when `globalThis.process` is missing) | none |

Resolution of the Calendar risk raised by the original author: the acceptance run must install **Calendar
through the registry flow of §2.5** (id `calendar`, version 1.5.10 at the time of writing), not the newest
release tag. With that build the "no `process` global" rule of §7.4 has no conflict inside the acceptance set,
and no host-side `process` shim is needed.

Because every other "(plugins)" statement about Calendar in this document was read from the 2.0.0 beta, the
1.5.10 bundle was scanned with the same patterns (plugins: scan of the fetched release). What **Calendar
1.5.10** touches beyond the public API:

| Member | Use in 1.5.10 |
|---|---|
| `window.app`, `window.moment` | throughout (23 and 12 references) |
| `app.plugins.getPlugin("periodic-notes")`, `app.plugins.getPlugin("calendar")` | reads `.settings` of the former and `.options` of **itself under the id `calendar`** — another reason the registry id matters |
| `app.internalPlugins.plugins["daily-notes"].enabled` | "is the daily-notes core plugin on" |
| `app.internalPlugins.getPluginById("daily-notes")?.instance?.options` | destructures `folder`, `format`, `template` |
| `app.foldManager.load(file)` and `app.foldManager.save(file, foldInfo)` | copies fold state from the template to a new note |
| `app.fileManager.promptForFileDeletion(file)` | context-menu "Delete" |
| `app.vault.getConfig("defaultViewMode")` | mode for opening a note |
| `app.workspace.layoutReady`, `app.workspace.activeLeaf` | the view destructures `view` from `activeLeaf` in a `file-open` handler once `layoutReady` is true, so `activeLeaf` must be non-null whenever `file-open` fires after layout load |
| `app.isMobile` | three reads |
| `workspace.trigger("file-menu", menu, file, "calendar-context-menu", null)` | fires the file menu itself |

Not used by 1.5.10 (beta only): `app.dragManager`, `app.customCss.theme`, `process`.

### 7.4 Platform profile HakDoc must present

Hard requirements — each follows from a failure that would otherwise occur:

| Item | Value | Reason |
|---|---|---|
| `Platform.isDesktopApp` | `false` always | Every Electron/Node path in the acceptance set is gated on it |
| `Platform.isDesktop` | `false` always | Templater treats it as "Node is available" and would throw during load when `require("util")` yields nothing |
| `Platform.isMobile`, `app.isMobile` | `true` always | The only tested configuration without Node; `isDesktop` and `isMobile` are complements everywhere in the app |
| `Platform.isMobileApp` | `true` | No shipped host has both `isDesktopApp` and `isMobileApp` false; code written as "mobile app, else desktop" would take the desktop branch |
| `require(<unknown>)` | returns `undefined`, never throws | §3.3 |
| `window.require`, `window.module`, `window.electron` | undefined | Templater and others probe them |
| `process`, `global`, `Buffer` | not defined by the host | Matches mobile; plugins that need a stub bring their own (Copilot). Copilot's stub is a `var process = globalThis.process \|\| {…}` at the top of its bundle, i.e. a local of the wrapper function of §3.1 — it does not leak to other plugins, and it would pick up a host-defined `globalThis.process` if one existed (plugins: shim read). So a host-side shim is not needed for Copilot and would change what its Node-detection code sees. |
| `app.vault.adapter` | an object that is **not** an instance of the exported `FileSystemAdapter` | `getBasePath()` callers must take their non-desktop branch |
| `FileSystemAdapter`, `CapacitorAdapter` | both exported as classes | `instanceof` against an undefined export would throw |
| `isDesktopOnly` plugins | `enablePlugin` returns `false` | Same rule as the app; HakDoc additionally shows its "requires desktop" message, where the app stays silent |

Derived values: `isPhone` / `isTablet` from the same media query as the app; `isIosApp` true on Apple
platforms (iOS, iPadOS, and macOS browsers — this is what emulation does), `isAndroidApp` true on Android,
both false elsewhere (as in emulation on Windows/Linux); `isMacOS` / `isWin` / `isLinux` / `isSafari` from the
user agent with the app's own rules.

Open decision for the architect (not settled by evidence): on a wide Mac browser window this profile makes
plugins render their *tablet* variants, while the user expects a desktop-looking shell. HakDoc's shell layout
is its own choice and can stay desktop-like, but the body classes (`is-mobile`, `is-tablet`) drive theme and
plugin CSS. The app always keeps flags and classes in sync. Recommended default: keep them in sync (tablet
profile on wide screens, with split panes, pinned sidebars and ribbon, all of which the tablet profile
allows), and revisit only if the Minimal theme's mobile rules prove unacceptable on desktop browsers.

## 8. Differences HakDoc introduces on purpose

| Topic | Obsidian 1.15.1 | HakDoc |
|---|---|---|
| Failed `onload` | half-loaded instance stays registered (§4.6) | roll back with `unload()`, remove instance, keep the id enabled, surface the error in settings |
| Desktop-only plugin on a non-desktop host | silent `false` | `false` plus an explicit message |
| Restricted-mode switch | localStorage, per device | architect's call: per-device as in the app, or a server-side setting so every client agrees; the key name and the `isEnabled()` / `setEnable()` API must stay |
| Script delivery | custom-protocol script element, eval fallback | HTTP endpoint returning the wrapped script, same wrapper and trailer |
| External settings change | file watcher on the local disk | server change notification with modification times |
| `workspace.protocolHandlers` | absent in 1.15.1 | optional alias of `protocolHandler.handlers` for older plugins |
| Throwing cleanup callback during unload | aborts the rest of the unload | may continue with the remaining callbacks and log; order must stay LIFO |

## 9. Conformance checklist

Each line is an assertion a headless test can make against a probe plugin.

1. Wrapper: `arguments.length === 3`; `module.exports === exports`; `Object.keys(module)` is `["exports"]`;
   `this === window`; an `Error` stack contains `plugin:<id>:<line>` with the true source line.
2. `require("obsidian") === require("obsidian")`; `require("@codemirror/text") === require("@codemirror/state")`;
   each legacy alias returns its target; `require("fs")` and `require("anything-else")` return `undefined`
   without throwing.
3. A bundle with `exports.default = A; exports.B = B` loads `A`.
4. Inside `onload` at cold start: `app.plugins.plugins[id] === this`; `app.plugins.loadingPluginId === id`;
   `app.workspace.layoutReady === false`; `app.vault.getFiles().length === 0`; `app.workspace.leftRibbon`
   exists; no element with the plugin's CSS is in `document.head`.
5. `onLayoutReady` callbacks run after `layoutReady` is true, in registration order, and run synchronously
   when registered after readiness.
6. After load the plugin's `<style>` is the element directly before `app.customCss.styleEl` (or before the
   previous plugin's neighbours in load order).
7. Unload order: last child, first child, cleanup callbacks in reverse, `onunload`; the stylesheet is gone
   when the cleanup callback of the last registration made during `onload` runs, and is still present while
   the cleanup of a registration made after load (for example in an `onLayoutReady` callback) runs.
8. `addCommand` returns the same object with prefixed `id` and `name`; `mobileOnly` commands are stored in
   mobile mode; an editor command has `checkCallback` assigned and appears in `editorCommands`.
9. `saveData({a: 1})` produces the text `{` newline two spaces `"a": 1` newline `}`; `loadData()` on a missing
   file resolves to `null` and logs nothing to the console.
10. A change to `data.json` made elsewhere calls `onExternalSettingsChange` once; the plugin's own `saveData`
    does not.
11. `enablePluginAndSave` calls `onUserEnable` after `onload` and after the stylesheet is injected; startup
    does not call it.
12. User-initiated disable detaches the plugin's leaves; a non-user disable leaves placeholders that turn back
    into real views when the type is registered again.
13. `community-plugins.json` is rewritten as a two-space-indented array within about a second of an
    enable/disable.
14. `Platform` matches §7.4; `app.vault.adapter instanceof FileSystemAdapter` is false.
15. (added) `plugin.registerCliHandler("x:y", "d", null, fn)` does not throw, stores an entry in
    `app.cli.handlers` whose description starts with `[<plugin name>]: `, and the entry is gone after unload.
16. (added) Before the layout is loaded, `app.workspace.rootSplit`, `leftSplit` and `rightSplit` are `null`
    (not `undefined`).
17. (added) `Object.keys(require("obsidian")).length` is at least 160 and includes `ViewRegistry`,
    `MarkdownPreviewSection`, `fuzzySearch` and `prepareQuery`; `require("@codemirror/view").PluginField`
    exists.
18. (added) With restricted mode on, `app.plugins.loadPlugin(id)` resolves to `undefined` and nothing is
    evaluated.

## Appendix A. Export names of the `obsidian` module in 1.15.1 (live, 160 names)

Classes: `AbstractInputSuggest`, `AbstractTextComponent`, `App`, `BaseComponent`, `BasesEntry`,
`BasesEntryGroup`, `BasesQueryResult`, `BasesView`, `BasesViewConfig`, `BooleanValue`, `ButtonComponent`,
`CapacitorAdapter`, `ColorComponent`, `Component`, `ConfirmationButton`, `ConfirmationModal`, `DateValue`,
`DropdownComponent`, `DurationValue`, `EditableFileView`, `Editor`, `EditorSuggest`, `Events`,
`ExtraButtonComponent`, `FileManager`, `FileSystemAdapter`, `FileValue`, `FileView`, `FuzzySuggestModal`,
`HTMLValue`, `HoverPopover`, `IconValue`, `ImageValue`, `ItemView`, `Keymap`, `LinkValue`, `ListValue`,
`MarkdownPreviewRenderer`, `MarkdownPreviewSection`, `MarkdownPreviewView`, `MarkdownRenderChild`,
`MarkdownRenderer`, `MarkdownView`, `Menu`, `MenuItem`, `MenuSeparator`, `MetadataCache`, `Modal`,
`MomentFormatComponent`, `NotNullValue`, `Notice`, `NullValue`, `NumberValue`, `ObjectValue`, `Plugin`,
`PluginSettingTab`, `PopoverState`, `PopoverSuggest`, `PrimitiveValue`, `ProgressBarComponent`,
`QueryController`, `RegExpValue`, `RelativeDateValue`, `RenderContext`, `Scope`, `SearchComponent`,
`SecretComponent`, `SecretStorage`, `Setting`, `SettingGroup`, `SettingPage`, `SettingTab`,
`SliderComponent`, `StringValue`, `SuggestModal`, `TAbstractFile`, `TExternalFile`, `TFile`, `TFolder`,
`TagValue`, `TextAreaComponent`, `TextComponent`, `TextFileView`, `ToggleComponent`, `UrlValue`, `Value`,
`ValueComponent`, `Vault`, `View`, `ViewRegistry`, `Workspace`, `WorkspaceContainer`, `WorkspaceFloating`,
`WorkspaceItem`, `WorkspaceLeaf`, `WorkspaceParent`, `WorkspaceRibbon`, `WorkspaceRoot`,
`WorkspaceSidedock`, `WorkspaceSplit`, `WorkspaceTabs`, `WorkspaceWindow`.

Values and functions: `Platform`, `apiVersion`, `moment`, `addIcon`, `arrayBufferToBase64`,
`arrayBufferToHex`, `base64ToArrayBuffer`, `debounce`, `displayTooltip`, `editorEditorField`,
`editorInfoField`, `editorLivePreviewField`, `editorViewField`, `finishRenderMath`, `fuzzySearch`,
`getAllTags`, `getBlobArrayBuffer`, `getFrontMatterInfo`, `getIcon`, `getIconIds`, `getLanguage`,
`getLinkpath`, `hexToArrayBuffer`, `htmlToMarkdown`, `iterateCacheRefs`, `iterateRefs`, `livePreviewState`,
`loadMathJax`, `loadMermaid`, `loadPdfJs`, `loadPixi`, `loadPrism`, `normalizePath`,
`parseFrontMatterAliases`, `parseFrontMatterEntry`, `parseFrontMatterStringArray`, `parseFrontMatterTags`,
`parseLinktext`, `parsePropertyId`, `parseYaml`, `prepareFuzzySearch`, `prepareQuery`,
`prepareSimpleSearch`, `removeIcon`, `renderMatches`, `renderMath`, `renderResults`, `request`,
`requestUrl`, `requireApiVersion`, `resolveSubpath`, `sanitizeHTMLToDom`, `setIcon`, `setTooltip`,
`sortSearchResults`, `stringifyYaml`, `stripHeading`, `stripHeadingForLink`.

Cross-check added during verification (static: the module's export table in the bundle was parsed and
compared name by name with this appendix and with the value-level `export` declarations of the 1.16.0
typings). The 160 names above are exactly the bundle's export table. Against the typings there are two
differences an implementer coding from `obsidian.d.ts` would miss:

- Runtime exports that the typings do **not** declare: `MarkdownPreviewSection`, `ViewRegistry`,
  `fuzzySearch`, `prepareQuery`.
- Classes the typings declare with `export class` that have **no runtime export** in 1.15.1:
  `MarkdownEditView`, `WorkspaceMobileDrawer`, `Tasks`, `DisplayValueComponent`. On the real app
  `require("obsidian").WorkspaceMobileDrawer` is `undefined`, so `x instanceof WorkspaceMobileDrawer` throws.
  HakDoc may export them (a superset is harmless) but must not rely on plugins being able to use them.
  Whether `DisplayValueComponent` is a 1.16.0 addition or a long-standing typings-only declaration was not
  determined.

The export table is defined with accessor properties (live bindings), all enumerable; `apiVersion` in
particular reflects the version string the host resolved at start.

`MarkdownPreviewRenderer` additionally exposes the static members `postProcessors`,
`codeBlockPostProcessors`, `recyclers`, `registerPostProcessor`, `unregisterPostProcessor`,
`registerCodeBlockPostProcessor`, `unregisterCodeBlockPostProcessor`, `createCodeBlockPostProcessor`,
`registerRecycler`, `unregisterRecycler`, `registerDomEvents`, `belongsToMe` (live).

`debounce(fn, wait = 0, resetTimer = false)` returns a function with `cancel()` and `run()`; without
`resetTimer`, calls made while a timer is pending only replace the arguments (static).

## Appendix B. What was not verified

- Everything about a real Capacitor build: `Platform` assignment and the absence of `process` / `Buffer` /
  `global` / `window.require`. (The *mechanism* that makes `require` return `undefined` when `window.require`
  is absent, and the fact that mobile evaluates plugins through the text-evaluation path, are now verified
  statically — §3.2, §3.3. The absence of `process` on mobile is additionally stated by the Copilot authors
  in their bundle's header comment.)
- Reading-view post-processor invocation could not be observed because the isolated window stayed hidden and
  never painted; the `ctx` keys in §5.3 come from the live-preview code-block path. (Static cross-check: the
  one `ctx` literal found in the bundle for a non-editor render has `docId`, `sourcePath`, `frontmatter`,
  `promises`, `addChild`, `getSectionInfo`, `replace`, `containerEl`, `el` and `displayMode`; `replaceCode` is
  added by the code-block processor itself.)
- Resolved since the first draft: the `options` key names of the `daily-notes` and `templates` core plugins
  (§6.4) are now confirmed in the app bundle.
- Copilot: only its `require` call sites were examined; no smoke test was run, and later module-scope uses of
  the stored (undefined) Node modules were not traced (§3.3).
- Whether a throwing cleanup callback really leaves the instance in `plugins` (§5.1, §8) was read from the code,
  not exercised. (Re-read during verification: `unloadPlugin` deletes the map entry only after `unload()`
  returns, and `Component.unload()` has no exception handling, so the reading stands.)
- The chain from Templater's helper constructor up to its `onload` (§7.3) was read, not executed.
- All statements tagged (live) could not be re-run by the verifier (no instance was launched). Those that the
  bundle implies were confirmed statically and are listed in the verification log; the rest were compared
  with the raw probe output where it was sampled, and otherwise stand on the original author's observation.
- Resolved since the first draft: the `github.com` host prefix of release-asset URLs (§2.5, now static).

## Verification log

Independent pass over this document, static evidence only (no Obsidian instance was launched). Method: the
identifiers of each claim were located in the 1.15.1 renderer bundle `app.js` (and the main-process bundle
`main.js` where noted) by string search, and the surrounding code was read; the `obsidian` export table was
parsed and diffed mechanically; plugin claims were re-checked against the downloaded bundles in
`.research/loader/plugins-dl/`; two public downloads were made (the registry `community-plugins.json` and the
Calendar 1.5.10 release). Scratch scripts and dumps are in `.research/verify-loader/`. "Raw output checked"
means the original author's probe output in `.research/live/loader/out/` was read, not reproduced.

Legend: **confirmed** = primary evidence agrees; **corrected** = the text was wrong or too broad and has been
changed in place (old → new); **added** = missing item inserted; **unverifiable** = no static evidence
either way, left on the original author's observation.

| # | Claim (section) | Result | How checked |
|---|---|---|---|
| 1 | Wrapper head text, newline + closing + `sourceURL` trailer, three parameters (§3.1) | confirmed | wrapper constant and eval helper in `app.js`; same constant and prefix/suffix builder in `main.js` |
| 2 | Plain call so `this === window`; `module` has the single key `exports`; `module.exports === exports` initially (§3.1) | confirmed | call site in `loadPlugin` |
| 3 | Stack frames read `plugin:<id>:<line>` with true line numbers (§3.1) | confirmed | raw output checked (`coldstart.json` carries such a frame) |
| 4 | Script-element path: page global `__obsidianPluginScript`, two arguments, `load`/`error` handling, fallback to eval (§3.2) | confirmed | script loader function in `app.js`; response builder in `main.js`; `Cache-Control: no-cache` in the protocol handler |
| 5 | "Trailer id is URI-encoded on the eval path [only]" (§3.2) | corrected | old: encoding is specific to path 2 → new: both paths encode (main process does it for path 1); identity for valid ids |
| 6 | Real mobile uses which delivery path (§3.2) | added | script root is requested only under `Platform.isDesktopApp`; mobile adapter is read through `readByUrl` then evaluated |
| 7 | Twelve legacy aliases and their targets (§3.3 table 1) | confirmed | alias map literal, all 12 keys and targets compared |
| 8 | Provided modules: `obsidian`, nine `@codemirror/*` ids, three `@lezer/*`; `text` is the `state` object (§3.3 table 2) | confirmed; summary wording corrected | module map literal. old summary: "eight `@codemirror/*` packages" → new: nine ids, eight objects |
| 9 | Export counts per module (§3.3 table 2) | confirmed, one annotated | export tables parsed: 160/30/6/115/58/12/19/29/13/8/6 match; `@codemirror/view` has 51 in its table, the 52nd is the host-added `PluginField` stub |
| 10 | Resolution order: aliases → provided → emulation notice + `null` → Node `require` (§3.3) | confirmed | `require` closure in `loadPlugin`; emulation test reads the body class at load time |
| 11 | Unknown ids yield `undefined` on mobile, no throw (§3.3, summary 3) | upgraded from inferred to static (mechanism) | fallback helper is "captured `window.require` AND its call"; premise "no `window.require` on mobile" stays inferred |
| 12 | "Templater, Kanban and Copilot all `require` Node modules at evaluation time" (summary 3, §3.3) | corrected | old: all three → new: only Copilot. Templater's two Node requires are inside a constructor behind `Platform.isDesktop`; Kanban's are `<window>.require(...)` inside functions behind `Platform.isDesktopApp`. Every call site was located in the bundles |
| 13 | CodeMirror compatibility patches: three `Prec` aliases, `Tree.prototype.iterate` arity shim, `PluginField` stub with four members (§3.3) | confirmed | patch statements next to the module map |
| 14 | Class selection: `module.exports`, else the original `exports`; then its `default`, else `module.exports`; both error texts; `new X(app, manifest)`; `instanceof Plugin` check after construction (§3.4) | confirmed | `loadPlugin` |
| 15 | `loadPlugin` order: store in `plugins[id]` → `await load()` → `await loadCSS()` → `onUserEnable()` if user-initiated (§4.3, summary 4) | confirmed | `loadPlugin` |
| 16 | Application start order, steps 2–11 (§4.1) | confirmed | `App.initializeWithAdapter`: managers, appearance, un-awaited custom CSS load, three awaited loads, 30 core plugins + awaited enable, awaited community `initialize()`, vault load, metadata cache, layout, opening behaviour, hooks |
| 17 | Step 1 property list of the `App` constructor (§4.1) | corrected (added) | old list omitted `embedRegistry`, `viewRegistry`, `shareReceiver`, `title`, `appId` → added; `window.app` assignment by the bootstrap confirmed |
| 18 | `rootSplit` is "undefined" before layout load (§4.1 table, §6.11) | corrected | old: undefined → new: `null` (class field initialisers); the probe recorded only truthiness (raw output checked) |
| 19 | Cold-start event order and state table (§4.1) | confirmed against raw output | `coldstart.json` |
| 20 | 3000 ms slow-plugin timer, button removes the id, saves and reloads (§4.1) | confirmed | `initialize()` |
| 21 | Manifest discovery: folders only, skip silently without manifest, `console.error` on parse failure, validation rules, `dir`/`author` mutation, duplicate-id rule (§2.2) | confirmed | `loadManifests`, `readManifest`, the two validator functions and both regular expressions (device-name test is case-insensitive: added) |
| 22 | Enabled list: array → `Set`, anything else → `[]`; startup iterates the file's array and loads only ids with a manifest; save scheduled after the loop; 1000 ms non-restarting debounce (§2.3) | confirmed | `initialize()`, debounce helper |
| 23 | Restricted mode: key name `enable-plugin-<appId>`, exact `"true"`, trust modal path with `globallyDisable`, modal class, accept → `setEnable(true)` + open settings tab, close → `globallyEnable`, early return with no manifests (§2.4) | confirmed | key builder, `isEnabled`, `initialize`, trust modal class |
| 24 | Behaviour of `enablePlugin` / `enablePluginAndSave` while restricted (§2.4, §4.2) | added | `loadPlugin` returns `undefined` without throwing; `enablePlugin` has no restricted-mode test and returns `true` |
| 25 | `setEnable(true/false)` semantics, not user-initiated (§2.4) | confirmed | `setEnable` |
| 26 | `enablePlugin` refusal list and order, `loadingPluginId` handling, failure notice + `console.error` text (§4.2) | confirmed | `enablePlugin` |
| 27 | `disablePlugin`, `unloadPlugin` (sets `_userDisabled`, sync `unload()`, then delete), `enablePluginAndSave`, `disablePluginAndSave`, `uninstallPlugin`, `getPlugin`/`getPluginManifest` null results (§4.2) | confirmed | manager methods |
| 28 | Registry and release URLs; `github.com` prefix "inferred" (§2.5) | confirmed; prefix upgraded to static | URL builder functions and their two host constants |
| 29 | Version choice through `versions.json`; write order `main.js` → `styles.css` → `manifest.json`; `data.json.bak`; source-map strip + marker; reinstall = disable then user-initiated enable; hard-coded refusals (§2.5) | confirmed | version helper, `installPlugin`, `writePluginFiles`, download helper, `enablePlugin` |
| 30 | `onLayoutReady`: synchronous when ready, otherwise queued with `loadingPluginId`; drain in order with a zero-delay sleep each; sync throw → log + notice, rejected promise → log; `layoutReadyCallbacksDone` (§4.4) | confirmed, condition sharpened | `onLayoutReady`, `loadLayout`. Added: the test is "queue is `null`", which becomes true only after the `layout-ready` event |
| 31 | Only visible leaves are built before `layoutReady`; view-registry listeners rebuild non-deferred leaves of a (un)registered type (§4.4) | confirmed | `setLayout` tail; workspace listeners on `view-registered` / `view-unregistered` |
| 32 | Stylesheet: `<style type="text/css">` inserted before `customCss.styleEl`, removal pushed on the stack (§4.5) | confirmed | `loadCSS` |
| 33 | "Stylesheet removal is the first thing undone" (summary 5, §4.5, §5.2, checklist 7) | corrected | old: always first → new: first only relative to registrations made during `onload`; later registrations are undone before it |
| 34 | Failed `onload` leaves the instance registered with `_loaded === true` (§4.6) | confirmed | `plugins[id]` is assigned before `load()`; `Plugin.load` sets `_loaded` before awaiting `onload`; nothing rolls back on throw |
| 35 | `loadData` null / `undefined` results; `saveData` two-space JSON, no debounce, swallowed write errors, explicit `mtime` (§4.7) | confirmed, two additions | `readJson`, `writeJson`, `saveData`. Added: the `null` case depends on the adapter error's `code === "ENOENT"`; `loadData` refreshes `_lastDataModifiedTime` when the hook exists |
| 36 | External-change detection through the vault `raw` event, folder name used as id, 50 ms debounce, comparison with `_lastDataModifiedTime`, `settingTab.update()` (§4.7) | confirmed, one addition | `onRaw`, `_onConfigFileChange`. Added: the remembered time is overwritten after every check; own writes are silent only because file mtime equals the remembered value |
| 37 | `Component` members and unload order: children LIFO → callbacks LIFO → `onunload`; no exception handling (§5.1) | confirmed | `Component` class. Added: `_loaded` is cleared first |
| 38 | `Events`: ref shape `{e, name, fn, ctx}`, snapshot dispatch, async rethrow (§5.1) | confirmed, one addition | `Events` class. Added: `off(name)` without a function removes all listeners of that name |
| 39 | `Plugin` own properties and async `load()` (§5.2) | confirmed | `Plugin` constructor and `load` |
| 40 | Registration table: `addCommand` id/name mutation, ribbon id `<plugin id>:<title>`, status-bar class rule (first offending character only), `addSettingTab`, `registerView` + user-disable detach, `registerExtensions`, hover source, post processor, code-block processor ordering and throw text, editor extension, editor suggest, protocol handler, Bases view, `registerCodeMirror` no-op (§5.3) | confirmed | `Plugin` class and the registries it calls; the four throw texts (view type, file extension, code-block language, protocol action) found verbatim |
| 41 | "`registerCliHandler` forwards to `app.cli`" (§5.3) | confirmed, detail added | description is prefixed with `[<plugin name>]: `; duplicate ids throw; undo passes command and handler |
| 42 | Completeness of the `Plugin` registration methods (§5.3) | corrected (added) | two prototype methods were missing: `registerGlobalFunc`, `registerInstanceFunc` (Bases formula functions; not in typings; unused by the acceptance set) |
| 43 | Templater's dependency on `registerCliHandler` | added | Templater 2.27.0 bundle read: `onload` constructs its command handler and calls its `setup()` directly; the last statement of `setup()` calls the method that invokes `registerCliHandler`, with no version or platform guard on the way |
| 44 | Commands: `mobileOnly` not stored off mobile; editor variants overwrite `checkCallback` and populate `editorCommands`; preview/properties/title refusals; `showOnMobileToolbar`; hotkeys; `changed` (§5.4) | confirmed | command manager and the two helper functions |
| 45 | `findCommand`, `listCommands`, `executeCommandById`, `executeCommand` (`lastEvent`, `true` unless thrown, log text), `removeCommand` (§6.2) | confirmed | command manager |
| 46 | Settings modal: `open`/`close`/`openTabById`/`openTab`/`addSettingTab` (calls `tab.update()`)/`removeSettingTab`, `lastTabId` (§6.3) | confirmed, details added | settings modal class and `SettingTab` base class; added `renderTab` rule, `instanceof` classification, base members |
| 47 | `PluginSettingTab` constructor and `getControlValue`/`setControlValue` on `plugin.settings` (§6.3) | confirmed | class definition |
| 48 | `internalPlugins`: `getPluginById` → wrapper, `getEnabledPluginById` → instance, event `change`, 30 core plugins loaded then enabled (§6.4) | confirmed | manager class; 30 `loadPlugin` calls counted |
| 49 | Hotkey manager: user entry replaces defaults, first matching command that does not throw consumes the key, repeat rule, reload on file change, catch-all scope handler (§6.6, §6.12) | confirmed | hotkey manager, `Scope.register` |
| 50 | View and embed registries: maps, events, throw texts (§6.7) | confirmed | both classes |
| 51 | `types.json` shape (§6.8) | confirmed | metadata type manager `save` |
| 52 | `loadLocalStorage` / `saveLocalStorage` key prefix, JSON, falsy removes (§6.9) | confirmed | `App` methods |
| 53 | Config dir override key `<appId>-config` and validity rule (§2.1) | confirmed | static getter on `App`, `validateConfigDir` |
| 54 | `getConfig` deep copy, `setConfig` semantics, default values list (§6.10) | confirmed, details added | vault methods and the defaults literal (every listed default compared); added the appearance-key list and the `showRibbon` materialisation |
| 55 | `workspace.activeEditor` accessor, `protocolHandler` singular with a `Map`, `OBS_ACT`, layout file names (§6.11) | confirmed | workspace and protocol-handler classes, file-name constants |
| 56 | "`layoutReady` is undocumented" (§6.11) | corrected | it is declared in the public typings |
| 57 | `apiVersion` string and `requireApiVersion` = "app version not lower than argument", unparseable → true (§7.1) | confirmed | version constant, comparison helper |
| 58 | `Platform` fields, getters, OS detection, Safari rule, emulation assignments (`isIosApp` copied from `isMacOS`), phone/tablet media query with 10 ms debounce and keyboard freeze, body classes (§7.2) | confirmed | `Platform` literal, `App` constructor, media-query helper, Electron bootstrap |
| 59 | Real-mobile column of the platform table (§7.2) | unverifiable | no Capacitor bootstrap in the bundle; stays (inferred). The emulation guard "not already mobile" shows a mobile bootstrap sets `isMobile` before `App` is constructed |
| 60 | Highest `minAppVersion` values in the acceptance set (§7.1) | confirmed | the seven downloaded manifests |
| 61 | Calendar and the "no `process` global" rule (§7.3, §7.4, author's risk list) | corrected / resolved | the examined build was the pre-release `calendar-beta` 2.0.0; the registry installs `calendar` 1.5.10, which has no `process` reference (public release fetched and scanned). `process` usage of all bundles tabulated |
| 62 | Copilot ships its own `process` stub (§7.3) | confirmed, scope clarified | stub is a wrapper-local `var` at the top of the bundle; it does not create a global |
| 63 | Appendix A: 160 export names | confirmed | mechanical diff, zero differences. Added: four runtime exports missing from the typings, four typings classes with no runtime export |
| 64 | `debounce` semantics (Appendix A) | confirmed | debounce helper |
| 65 | Throwing cleanup callback leaves the instance registered (§5.1, §8, Appendix B) | confirmed by reading | `unloadPlugin` + `Component.unload` |
| 66 | Remaining (live) statements: DOM classes of ribbon buttons and settings elements, the list of built-in view types and extensions, core-plugin instance method lists, `metadataTypeManager` contents and fresh-vault defaults, the method arities in §6, `customCss` member list, `document.currentScript` being `null`, console `require('obsidian')` failing, `window.Capacitor` on desktop | **not checked** (most are statically checkable, but were not) | left as (live) on the original author's observation; raw outputs exist and were only sampled (`coldstart.json`) |
| 67 | Core-plugin `options` key names "come from third-party plugin code" (§6.4, Appendix B) | upgraded to static, one key added | bodies of the `daily-notes` and `templates` core-plugin classes scanned for reads of `options`: `format`, `folder`, `template`, `autorun`; `folder`, `dateFormat`, `timeFormat` |
| 68 | The 30 core-plugin ids and which are on by default (§6.4) | confirmed | every class with the id/name/description/`defaultOn` field pattern extracted: 30 ids, the same 21 marked default-on |
| 69 | Built-in protocol actions (§6.11) | confirmed, one added | registration call sites collected: the twelve listed, plus `unique` from the off-by-default `zk-prefixer` core plugin |
| 70 | Calendar attributions throughout §6 and §7.3 | corrected (re-attributed) | old: read from the 2.0.0 beta → new: re-scanned on 1.5.10 with the original author's scan script; `dragManager` and `process` are beta-only, `internalPlugins`, `foldManager`, `getConfig("defaultViewMode")`, `promptForFileDeletion` and the self-lookup `getPlugin("calendar")` added (§7.3 table) |
| 71 | Built-in settings tab ids (§6.3) | confirmed (presence) | each of the nine ids occurs as a tab-id assignment in the bundle; order and completeness not checked |

Totals: 71 claim groups — 40 confirmed as written, 16 confirmed with a detail added or an evidence tag
upgraded, 10 corrected, 3 newly added items, 1 unverifiable (row 59), 1 not checked (row 66).
