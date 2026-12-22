# Plugin surface: what the acceptance set actually uses

## What implementers must do

1. **Report the mobile platform profile to plugins on every client, including the Mac** (full vector in section 2:
   `isMobile` and `isMobileApp` true, `isDesktop` and `isDesktopApp` false). Templater's `onload` synchronously
   reaches `require("util")` and `require("child_process")` behind nothing but `Platform.isDesktop`; Copilot loads
   its Node-backed agent module during startup when `Platform.isDesktopApp && !Platform.isMobile`. The cost: Mac
   users get each plugin's mobile code path, and three mobile-only internals must exist (section 2).
2. **`require` serves `obsidian`, `@codemirror/state`, `@codemirror/view`, `@codemirror/language`,
   `@codemirror/commands` and throws for everything else.** Those five are the only modules required while a bundle
   evaluates. The module objects must be plain objects whose exports are own enumerable properties, with no `default` key.
3. **Build tier 0 first** (section 4.2): 14 base classes that bundles subclass at evaluation time, plus the 17
   `Plugin`/`Component` methods called from `onload` (section 4.3). A missing base class fails the whole bundle before
   `onload` runs.
4. **Implement the 34 `app.*` members that are not in the public typings** (section 4.5). Six sit on a load path; the
   rest fail later, at first use. Add the instance internals `Editor#cm`, `WorkspaceLeaf#id` and
   `Component#_loaded` (section 5).
5. **Provide the untyped globals `window.app` and `window.moment`**, the typed global helpers and the DOM prototype
   extensions (section 4.7).
6. **Inject every stylesheet (theme, plugin `styles.css`, snippets) as a `<style>` element holding the original text,
   comments included, then trigger `css-change` on the workspace.** Style Settings reads
   `document.styleSheets[i].ownerNode.textContent`; a `<link>` or a constructed stylesheet is invisible to it.
7. **Declare an app version of at least 1.14.0 and resolve plugin versions the way Obsidian does** (section 1).
   Minimal 9.1.4 needs 1.14.0, Tasks 8.7.0 needs 1.13.1, Templater 2.27.0 needs 1.13.0.
8. **Copilot 4.2.0 will load, but its agent mode cannot work in a browser** (section 1.2). Decide whether the acceptance
   criterion is "chat view opens" or whether another plugin stands in for the agent.

## 0. Scope and method

The eight acceptance plugins (Voice, Dataview, Templater, Calendar, Tasks, Kanban, Style Settings, Copilot) and the
Minimal theme. Everything here was extracted **statically** from the release files with
`tools/compat/scan-plugin-api.mjs` and cross-checked against `node_modules/obsidian/obsidian.d.ts` (typings 1.16.0) and
the Obsidian 1.15.1 bundle. **No plugin code was executed**: a dynamic load trace was prepared, and running it was
blocked by the session's permission classifier, so every "load path" statement is static inference unless a site is
cited as read. Tables between `<!--GEN:…-->` markers are generated from the scan output; identifiers and counts only.

## 1. Inventory

### 1.1 Versions scanned

Version rule used for every plugin: the version in `manifest.json` on the repository's default branch, then the GitHub
release with that tag. This is what the Obsidian installer fetches (inferred: from the community-plugin release
convention; the loader researcher owns the exact contract). `releases/latest` is **not** equivalent, see the notes below.

<!--GEN:inventory-->
| Plugin (id) | Version scanned | minAppVersion | isDesktopOnly | main.js | styles.css | Lexer | `require` targets (eager at load / deferred) |
|---|---|---|---|---|---|---|---|
| Voice (`voice`) | 1.18.1 | 1.7.2 | false | 934 kB | 24 kB | ok | eager: `obsidian` |
| Dataview (`dataview`) | 0.5.68 | 0.13.11 | false | 2322 kB | 3 kB | ok | eager: `obsidian`, `@codemirror/state`, `@codemirror/view`, `@codemirror/language` |
| Templater (`templater-obsidian`) | 2.27.0 | 1.13.0 | false | 445 kB, minified | 4 kB | ok | eager: `obsidian`, `@codemirror/language`, `@codemirror/state`; deferred: `util`, `child_process` |
| Calendar (`calendar`) | 1.5.10 | 0.9.11 | false | 138 kB | none | ok | eager: `obsidian` |
| Tasks (`obsidian-tasks-plugin`) | 8.7.0 | 1.13.1 | false | 1063 kB, minified | 28 kB | ok | eager: `obsidian`, `@codemirror/view` |
| Kanban (`obsidian-kanban`) | 2.0.51 | 1.0.0 | false | 967 kB, minified | 59 kB | ok | eager: `obsidian`, `@codemirror/state`, `@codemirror/view`, `@codemirror/commands`; deferred: `electron`, `fs/promises`, `path` |
| Style Settings (`obsidian-style-settings`) | 1.0.9 | 0.11.5 | false | 151 kB, minified | 14 kB | ok | eager: `obsidian` |
| Copilot (`copilot`) | 4.2.0 | 1.11.4 | false | 5438 kB, minified | 94 kB | ok | eager: `obsidian`, `@codemirror/view`, `@codemirror/state`; deferred: `path`, `fs`, `os`, `fs/promises`, `crypto`, `child_process`, `util`, `node:fs`, `node:path`, `electron`, `events`, `node:process`, `async_hooks`, `readline`, `stream`, `node:os`, `buffer`, `net`, `url`, `string_decoder`, `tls`, `module`, `http`, `https`, `zlib` |
| Minimal (theme) | 9.1.4 | 1.14.0 | n/a | – | theme.css 261 kB | – | – |
<!--/GEN:inventory-->

"Eager" means the `require` call runs while `main.js` evaluates; "deferred" means it sits in a function that is not
reached at evaluation time (inferred: scanner's reachability over lazy-init wrappers, section 6.3).

Notes (verified: downloaded manifests and release assets):

- **No plugin in the set declares `isDesktopOnly: true`.**
- **Calendar.** `releases/latest` is tag `2.0.0-beta.2`, whose manifest has id `calendar-beta`. The registry id
  `calendar` resolves to 1.5.10, which is what was scanned. 1.5.10 ships no `styles.css`; its CSS is inside `main.js`.
- **Dataview.** The root manifest says 0.5.68. Tag 0.5.70 exists and is `releases/latest`, but its manifest still says
  0.5.68. The two `main.js` files differ in one loop of the Markdown render helper; the scanned surface is identical.
- **Voice.** The vault copy is 1.18.1 and that is what was scanned, as instructed. Upstream is 1.22.1 (kept in
  `.research/plugins/_alt/`, not scanned into the merged result).
- **Minimal** has no releases contract: `manifest.json` and `theme.css` come from the default branch.

### 1.2 Desktop-only behaviour inside plugins that claim mobile support

Three plugins reference Node or Electron despite `isDesktopOnly: false`. None of these requires is eager.

| Plugin | What it reaches for | Gate | Consequence for HakDoc |
|---|---|---|---|
| **Copilot 4.2.0** | 24 Node module names, most through a helper (`path`, `fs`, `fs/promises`, `os`, `crypto`, `child_process`, `net`, `http`, `https`, `tls`, `zlib`, `stream`, `readline`, …), `electron` in four `try` blocks | One predicate, `Platform.isDesktopApp && !Platform.isMobile`, decides three things (verified: read each site): the Node helper throws without it; startup imports the agent module and builds the session manager only with it; and it selects which view types are registered. The session manager's constructor also throws "desktop only" when `Platform.isMobile`, but it is only constructed behind the predicate. | Agent mode (Claude Code, Codex, OpenCode as subprocesses) cannot run in a browser on any profile. On the mobile profile Copilot registers three view types (section 3.8) and skips the agent module. With `isDesktopApp = true` it would call the Node helper during startup and fail. |
| **Templater 2.27.0** | `util`, `child_process` in the constructor of its system-command helper; `window.require` for user scripts | `Platform.isDesktop` only, no `try` (verified: read the site) | With `Platform.isDesktop = true` and no Node `require`, construction throws inside `onload`. The chain is synchronous: `onload` constructs the templater object, whose constructor builds the functions generator, then the user-functions object, then the system-command helper (verified: read all four constructors). |
| **Kanban 2.0.51** | `electron` (`remote.clipboard`), `fs/promises`, `path` via `<window>.require(...)` | One site behind `Platform.isDesktopApp`; one site ungated but only reached from paste/drop handling (verified: read both sites) | Safe on the mobile profile. Pasting files into a card may hit the ungated path; expect a caught error at worst (inferred). |

**Proposal for the agent slot.** Keep Copilot in the set with the criterion "loads, registers `copilot-chat-view`, chat
view opens". For an agent that edits the vault, HakDoc's own server-side agent is the fit, since no browser plugin can
spawn processes. If a plugin must fill the slot, Smart Composer (`smart-composer`, 1.2.9, `isDesktopOnly: false`,
`minAppVersion` 0.15.0) is the candidate; it has **not** been scanned. Agent Client (`agent-client`) is
`isDesktopOnly: true` and is out.

## 2. Platform profile

`Platform` flags the set reads, by plugin (verified: scanner, statics on the `obsidian` export):

| Flag | Read by |
|---|---|
| `Platform.isMobile` | Copilot ×17, Kanban ×10, Templater ×5, Voice ×1 |
| `Platform.isDesktopApp` | Kanban ×2, Copilot ×1, Templater ×1 |
| `Platform.isDesktop` | Templater ×2 |
| `Platform.isPhone` | Kanban ×3 |
| `Platform.isMacOS` | Copilot ×5, Dataview ×2 |
| `Platform.isIosApp`, `Platform.isWin` | Copilot ×1 each |

Calendar and Dataview's bundled calendar read the untyped `app.isMobile` instead (×3 each). Tasks and Style Settings
read no platform flag.

Recommended vector, the same on every client: `isMobile: true`, `isMobileApp: true`, `isDesktop: false`,
`isDesktopApp: false`, `isPhone` and `isTablet` from the viewport (Kanban reads `isPhone`), `isMacOS` / `isWin` /
`isLinux` / `isSafari` from the real browser (Copilot and Dataview use `isMacOS` for modifier-key labels, inferred),
`isIosApp` and `isAndroidApp` false unless the client really is one (Copilot reads `isIosApp`).

`isDesktop: true` with `isDesktopApp: false` is not a state Obsidian produces and breaks Templater as described in
section 1.2. The price of the mobile vector is that Mac users get mobile behaviour inside plugins: Templater shows a
button where desktop shows a checkbox and disables system commands, Copilot hides hover-only controls and opens
tooltips on tap, Kanban switches to its mobile editor handling (verified: the cited sites; the UI effect of each is
inferred).

What the mobile profile obliges the host to provide (verified: each site read in the bundle):

| Member | Needed by | When |
|---|---|---|
| `app.mobileToolbar.update()` | Kanban | Focus and blur of a card editor when `Platform.isMobile` |
| `app.vault.adapter.fs.uri` and `app.vault.adapter.basePath` | Templater | `tp.file.path()` when `Platform.isMobile` |
| An ancestor `.workspace-drawer` lookup that may return null | Copilot | Chat view open when `Platform.isMobile` |

`app.vault.adapter` must **not** be an `instanceof FileSystemAdapter`: Templater and Copilot use that test, next to the
platform flag, to decide whether a real file-system path exists. `FileSystemAdapter` must still be exported as a class
so the `instanceof` evaluates.

Open decision: whether `body.is-mobile` follows `Platform.isMobile`. The class drives CSS in Minimal (26 selectors),
Kanban, Tasks and Copilot; the flag drives script. They can be set independently.

## 3. Per plugin

Smoke-test assertions assume the host prefixes command ids with `<plugin id>:` (inferred: Obsidian convention; confirm
with the loader spec).

### 3.1 Voice 1.18.1

<!--GEN:plugin:voice-->
- **`obsidian` exports used (16):** `setIcon`×40, `Notice`×26, `Setting`×26, `TFile`×11, `requestUrl`×10, `normalizePath`×4, `MarkdownView`×2, `Menu`×2, `Modal`×2 (extends), `TFolder`×2, `ItemView`×1 (extends), `MarkdownRenderer`×1, `Platform`×1, `Plugin`×1 (extends), `PluginSettingTab`×1 (extends), `SuggestModal`×1 (extends)
- **Inherited `Plugin`/`Component` methods called from `onload` and the own methods it reaches (static):** `addCommand`×2, `addRibbonIcon`×1, `addSettingTab`×1, `loadData`×1, `registerView`×1, `saveData`×1
- **Static members / flags:** `MarkdownRenderer.render`×1, `Platform.isMobile`×1
- **`app.*` members in the public typings (21):** `app.workspace.getActiveFile`×15, `app.vault.getAbstractFileByPath`×11, `app.workspace.getLeavesOfType`×5, `app.workspace.on`×3, `app.vault.on`×3, `app.workspace.getRightLeaf`×2, `app.vault.createBinary`×2, `app.vault.modifyBinary`×2, `app.fileManager.renameFile`×2, `app.fileManager.trashFile`×2, `app.workspace.getActiveViewOfType`×1, `app.workspace.onLayoutReady`×1, `app.workspace.revealLeaf`×1, `app.vault.cachedRead`×1, `app.vault.createFolder`×1, `app.vault.getAllLoadedFiles`×1, `app.vault.getFiles`×1, `app.vault.getResourcePath`×1, `app.vault.getRoot`×1, `app.vault.modify`×1, `app.vault.read`×1
- **`app.*` members NOT in the public typings (0):** none found
- **Events subscribed (receiver known):** `workspace:active-leaf-change`, `vault:create`, `vault:delete`, `vault:rename`
- **Literal facts** (a leading `~` means the value was resolved from a module-level constant, heuristic): command ids: `decrease-speed`, `download-audio`, `fast-forward-audio`, `increase-speed`, `next-speaker`, `open-player`, `pause-audio`, `play-075`, `play-085`, `play-115`, `play-125`, `play-audio`, `play-or-stop-audio`, `rewind-audio`, `show-whats-new`, `stop-audio`; view types: `~voice-player-view`; ribbon icons: `audio-lines`, `play-circle`
- **Globals (bare identifiers):** `Buffer`×6, `activeDocument`×5, `process`×4, `createEl`×1
- **DOM/prototype helpers (unambiguous names):** `createDiv`×34, `createEl`×33, `addClass`×31, `removeClass`×26, `createSpan`×24, `setText`×21, `toggleClass`×17, `empty`×8, `setCssProps`×5, `hasClass`×1
- **Browser APIs needing a host decision:** Blob×14, TextDecoder/TextEncoder×9, ReadableStream×8, Buffer (Node global)×5, crypto.subtle×5, URL.createObjectURL×3, AbortController×2, FileReader×2, crypto.getRandomValues×2, crypto.randomUUID×2, performance.now×2, process.* (Node global)×2, requestAnimationFrame×2, structuredClone×2, fetch()×1, navigator.userAgent×1, new Audio() / HTMLAudioElement×1. HTTP: `requestUrl`×10, `fetch()`×1, XHR×0.
- **styles.css:** 159 rules, 102 classes (9 also defined by the host), 24 host variables read, 0 host variables overridden, 6 read but defined by neither.
<!--/GEN:plugin:voice-->

Smoke test: `onload` resolves; view type `voice-player-view` is registered; the 16 command ids above exist; ribbon
icons `audio-lines` and `play-circle` exist; executing `voice:open-player` reveals a `voice-player-view` leaf in the
right sidebar. Speech itself needs provider credentials and `requestUrl`; leave it out of the smoke test.

### 3.2 Dataview 0.5.68

<!--GEN:plugin:dataview-->
- **`obsidian` exports used (13):** `Setting`×27, `Component`×7 (extends), `TFile`×5, `editorInfoField`×5, `MarkdownRenderChild`×3 (extends), `MarkdownRenderer`×3, `TFolder`×3, `editorLivePreviewField`×3, `MarkdownView`×2, `Platform`×2, `Plugin`×1 (extends), `PluginSettingTab`×1 (extends), `debounce`×1
- **Inherited `Plugin`/`Component` methods called from `onload` and the own methods it reaches (static):** `addCommand`×3, `register`×2, `addChild`×1, `addSettingTab`×1, `debouncedRefresh`×1, `loadData`×1, `registerEditorExtension`×1, `registerEvent`×1, `registerMarkdownCodeBlockProcessor`×1, `registerMarkdownPostProcessor`×1
- **Static members / flags:** `MarkdownRenderer.render`×2, `Platform.isMacOS`×2, `MarkdownRenderer.renderMarkdown`×1
- **CodeMirror / Lezer members:** `@codemirror/view`: `Decoration`, `ViewPlugin`, `WidgetType`; `@codemirror/language`: `syntaxTree`, `tokenClassNodeProp`; `@codemirror/state`: `RangeSetBuilder`, `RangeValue`, `StateEffect`, `StateField`
- **`app.*` members in the public typings (24):** `app.metadataCache.getFirstLinkpathDest`×11, `app.vault.getAbstractFileByPath`×4, `app.vault.on`×4, `app.workspace.trigger`×4, `app.vault.adapter`×3, `app.vault.getMarkdownFiles`×3, `app.metadataCache.resolvedLinks`×3, `app.metadataCache.trigger`×3, `app.workspace.on`×3, `app.vault.cachedRead`×2, `app.vault.read`×2, `app.metadataCache.getFileCache`×2, `app.vault.adapter.read`×2, `app.workspace.openLinkText`×2, `app.vault.getResourcePath`×1, `app.metadataCache.on`×1, `app.vault.adapter.write`×1, `app.workspace.getActiveViewOfType`×1, `app.workspace.getUnpinnedLeaf`×1, `app.workspace.iterateAllLeaves`×1, `app.workspace.layoutReady`×1, `app.workspace.offref`×1, `app.workspace.onLayoutReady`×1, `app.workspace.updateOptions`×1
- **`app.*` members NOT in the public typings (3):** `app.isMobile`×3, `app.appId`×1, `app.internalPlugins.plugins`×1
- **Events subscribed (receiver known):** `workspace:dataview:refresh-views`, `workspace:layout-change`, `vault:rename`, `vault:delete`, `vault:modify`, `metadataCache:resolve`
- **Events it triggers itself:** `workspace:dataview:refresh-views`, `workspace:link-hover`, `metadataCache:dataview:metadata-change`, `metadataCache:dataview:index-ready`, `metadataCache:dataview:api-ready`
- **Literal facts** (a leading `~` means the value was resolved from a module-level constant, heuristic): command ids: `dataview-drop-cache`, `dataview-force-refresh-views`, `dataview-rebuild-current-view`
- **Globals (bare identifiers):** `localStorage`×21, `Buffer`×5, `createFragment`×5, `createSpan`×3, `createDiv`×1
- **`window.*` members of interest:** `window.CodeMirror`×4, `window.app`×3, `window.moment`×3
- **DOM/prototype helpers (unambiguous names):** `appendText`×30, `createEl`×26, `createSpan`×7, `empty`×5, `addClasses`×3, `isShown`×2, `onNodeInserted`×2, `addClass`×1, `findAllSelf`×1, `removeClass`×1
- **Browser APIs needing a host decision:** localStorage×21, global.* (Node global)×11, FileReader×5, Buffer (Node global)×4, navigator.userAgent×4, requestAnimationFrame×4, Blob×3, indexedDB×3, MessageChannel×2, eval()×2, fetch()×2, MutationObserver×1, URL.createObjectURL×1, Worker×1, XMLHttpRequest×1, navigator.language(s)×1, navigator.platform×1, new Function()×1. HTTP: `requestUrl`×0, `fetch()`×2, XHR×1.
- **styles.css:** 20 rules, 14 classes (1 also defined by the host), 8 host variables read, 0 host variables overridden, 0 read but defined by neither.
<!--/GEN:plugin:dataview-->

Code-block languages are `dataview` and the setting `dataviewJsKeyword` (default `dataviewjs`); the processor returned
by `registerMarkdownCodeBlockProcessor` gets its `sortOrder` set to -100 (verified: read the site). Dataview names its
IndexedDB cache `dataview/cache/<app.appId>` and falls back to `shared` when `appId` is missing (verified: read the
site), so `appId` should be a stable string per vault.

Smoke test: `window.DataviewAPI` is defined; `dataview:index-ready` fires on `metadataCache`; a note containing a
`dataview` block with `TABLE file.name FROM ""` renders an element matching `table.dataview.table-view-table` with one
row per note.

### 3.3 Templater 2.27.0

<!--GEN:plugin:templater-obsidian-->
- **`obsidian` exports used (34):** `Setting`×17, `normalizePath`×15, `moment`×11, `TFile`×9, `Modal`×8 (extends), `Platform`×8, `TFolder`×8, `ButtonComponent`×7, `MarkdownView`×5, `AbstractInputSuggest`×3 (extends), `FileSystemAdapter`×2, `FuzzySuggestModal`×2 (extends), `Notice`×2, `TextComponent`×2, `getFrontMatterInfo`×2, `ConfirmationModal`×1 (extends), `EditorSuggest`×1 (extends), `Plugin`×1 (extends), `PluginSettingTab`×1 (extends), `SettingGroup`×1, `SettingPage`×1 (extends), `TextAreaComponent`×1, `Vault`×1, `addIcon`×1, `debounce`×1, `getAllTags`×1, `getLanguage`×1, `parseLinktext`×1, `parseYaml`×1, `prepareFuzzySearch`×1, `requestUrl`×1, `resolveSubpath`×1, `setIcon`×1, `stringifyYaml`×1
- **Inherited `Plugin`/`Component` methods called from `onload` and the own methods it reaches (static):** `addRibbonIcon`×1, `addSettingTab`×1, `loadData`×1, `saveData`×1
- **Static members / flags:** `Platform.isMobile`×5, `Platform.isDesktop`×2, `moment.duration`×2, `Platform.isDesktopApp`×1, `Vault.recurseChildren`×1
- **CodeMirror / Lezer members:** `@codemirror/state`: `Prec`; `@codemirror/language`: `StreamLanguage`
- **Node / Electron requires:** `util`×1 (bare; deferred; 1 near a platform check), `child_process`×1 (bare; deferred; 1 near a platform check), `<dynamic>`×1 (member; deferred; 1 near a platform check)
- **`app.*` members in the public typings (27):** `app.workspace.activeEditor`×8, `app.vault.adapter`×6, `app.vault.read`×6, `app.workspace.trigger`×5, `app.vault.on`×4, `app.vault.getAbstractFileByPath`×3, `app.metadataCache.getFileCache`×3, `app.metadataCache.getFirstLinkpathDest`×3, `app.vault.cachedRead`×2, `app.vault.createFolder`×2, `app.vault.modify`×2, `app.workspace.getActiveViewOfType`×2, `app.workspace.on`×2, `app.workspace.onLayoutReady`×2, `app.workspace.updateOptions`×2, `app.fileManager.renameFile`×2, `app.vault.adapter.getBasePath`×2, `app.vault.create`×1, `app.vault.delete`×1, `app.vault.getAllFolders`×1, `app.vault.getMarkdownFiles`×1, `app.vault.getRoot`×1, `app.vault.process`×1, `app.workspace.getActiveFile`×1, `app.workspace.getLeaf`×1, `app.workspace.activeEditor.file`×1, `app.fileManager.getNewFileParent`×1
- **`app.*` members NOT in the public typings (8):** `app.vault.getConfig`×3, `app.vault.exists`×1, `app.vault.getAbstractFileByPathInsensitive`×1, `app.vault.getAvailablePath`×1, `app.openWithDefaultApp`×1, `app.vault.adapter.basePath`×1, `app.vault.adapter.fs`×1, `app.internalPlugins.getEnabledPluginById`×1
- **Events subscribed (receiver known):** `workspace:templater:all-templates-executed`, `workspace:file-menu`, `vault:create`, `vault:delete`, `vault:rename`
- **Events it triggers itself:** `workspace:templater:all-templates-executed`, `workspace:templater:new-note-from-template`, `workspace:templater:template-appended`, `workspace:templater:overwrite-file`
- **Literal facts** (a leading `~` means the value was resolved from a module-level constant, heuristic): command ids: `create-new-note-from-template`, `insert-templater`, `jump-to-next-cursor-location`, `replace-in-file-templater` (+2 with non-literal id); ribbon icons: `templater-icon`; vault config keys read: `newFileLocation`, `openBehavior`, `vimMode`; other plugins probed: `daily-notes`; `app.loadLocalStorage` keys: `~templater-local-settings`
- **Globals (bare identifiers):** `createFragment`×14, `createEl`×11, `createSpan`×3, `isBoolean`×3, `activeDocument`×2, `process`×1
- **`window.*` members of interest:** `window.CodeMirror`×9, `window.require`×2, `window.CodeMirrorAdapter`×1
- **DOM/prototype helpers (unambiguous names):** `createEl`×37, `addClass`×15, `empty`×14, `createDiv`×11, `setText`×5, `createSpan`×4, `setAttr`×1
- **Browser APIs needing a host decision:** WebAssembly×5, TextDecoder/TextEncoder×2, window.require / globalThis.require×2, Blob×1, URL.createObjectURL×1, fetch()×1, navigator.clipboard×1, new Function()×1. HTTP: `requestUrl`×1, `fetch()`×1, XHR×0.
- **styles.css:** 31 rules, 45 classes (22 also defined by the host), 13 host variables read, 0 host variables overridden, 0 read but defined by neither.
<!--/GEN:plugin:templater-obsidian-->

Smoke test: `onload` resolves on the mobile profile; commands `templater-obsidian:insert-templater`,
`:replace-in-file-templater`, `:create-new-note-from-template`, `:jump-to-next-cursor-location` exist; icon
`templater-icon` is registered and on the ribbon; running `replace-in-file-templater` on a note containing
`<% tp.date.now("YYYY") %>` replaces it with the current year.

### 3.4 Calendar 1.5.10

<!--GEN:plugin:calendar-->
- **`obsidian` exports used (12):** `Setting`×8, `normalizePath`×4, `Notice`×3, `FileView`×2, `TFile`×2, `Vault`×2, `ItemView`×1 (extends), `Menu`×1, `Modal`×1 (extends), `Plugin`×1 (extends), `PluginSettingTab`×1 (extends), `parseFrontMatterTags`×1
- **Inherited `Plugin`/`Component` methods called from `onload` and the own methods it reaches (static):** `addCommand`×3, `addSettingTab`×1, `loadData`×1, `register`×1, `registerEvent`×1, `registerView`×1, `saveData`×1
- **Static members / flags:** `Vault.recurseChildren`×2
- **`app.*` members in the public typings (15):** `app.workspace.getUnpinnedLeaf`×4, `app.workspace.splitActiveLeaf`×4, `app.workspace.trigger`×4, `app.vault.cachedRead`×3, `app.vault.getAbstractFileByPath`×3, `app.vault.on`×3, `app.workspace.getLeavesOfType`×3, `app.workspace.layoutReady`×3, `app.workspace.on`×3, `app.vault.create`×2, `app.vault.createFolder`×1, `app.metadataCache.getFileCache`×1, `app.metadataCache.getFirstLinkpathDest`×1, `app.workspace.activeLeaf`×1, `app.workspace.getRightLeaf`×1
- **`app.*` members NOT in the public typings (7):** `app.foldManager`×3, `app.isMobile`×3, `app.plugins.getPlugin`×3, `app.internalPlugins.getPluginById`×1, `app.internalPlugins.plugins`×1, `app.vault.getConfig`×1, `app.fileManager.promptForFileDeletion`×1
- **Events subscribed (receiver known):** `workspace:periodic-notes:settings-updated`, `workspace:file-open`, `workspace:layout-ready`, `vault:create`, `vault:delete`, `vault:modify`
- **Events it triggers itself:** `workspace:file-menu`, `workspace:link-hover`
- **Literal facts** (a leading `~` means the value was resolved from a module-level constant, heuristic): command ids: `open-weekly-note`, `reveal-active-note`, `show-calendar-view`; view types: `~calendar`; vault config keys read: `defaultViewMode`; other plugins probed: `periodic-notes`, `calendar`, `daily-notes`
- **Globals (bare identifiers):** `localStorage`×1
- **`window.*` members of interest:** `window.app`×23, `window.moment`×12
- **DOM/prototype helpers (unambiguous names):** `createEl`×10, `createDiv`×2, `detach`×1, `empty`×1
- **Browser APIs needing a host decision:** navigator.language(s)×2, localStorage×1. HTTP: `requestUrl`×0, `fetch()`×0, XHR×0.
<!--/GEN:plugin:calendar-->

Calendar waits for the workspace event `layout-ready` when `workspace.layoutReady` is false at `onload`. That event is
not in the typings; Obsidian 1.15.1 still triggers it (verified: one trigger site in `app.js`). It reads daily-note
settings from `app.internalPlugins.getPluginById("daily-notes")?.instance?.options` as `{ format, folder, template }`
(verified: read the site).

Smoke test: view type `calendar` is registered; after layout-ready a `calendar` leaf exists in the right sidebar and
contains `#calendar-container`; commands `calendar:show-calendar-view`, `:open-weekly-note`, `:reveal-active-note` exist.

### 3.5 Tasks 8.7.0

<!--GEN:plugin:obsidian-tasks-plugin-->
- **`obsidian` exports used (30):** `Notice`×18, `ButtonComponent`×8, `Modal`×7 (extends), `MarkdownView`×6, `Setting`×6, `setIcon`×5, `TFile`×4, `debounce`×4, `MarkdownRenderer`×3, `MarkdownRenderChild`×2 (extends), `Menu`×2 (extends), `TextAreaComponent`×2, `displayTooltip`×2, `setTooltip`×2, `Component`×1, `ConfirmationModal`×1, `EditorSuggest`×1 (extends), `Keymap`×1, `Plugin`×1 (extends), `PluginSettingTab`×1 (extends), `SuggestModal`×1 (extends), `TextComponent`×1, `editorInfoField`×1, `getAllTags`×1, `getLanguage`×1, `getLinkpath`×1, `parseFrontMatterTags`×1, `prepareFuzzySearch`×1, `prepareSimpleSearch`×1, `sanitizeHTMLToDom`×1
- **Inherited `Plugin`/`Component` methods called from `onload` and the own methods it reaches (static):** `addSettingTab`×1, `loadData`×1, `registerEditorExtension`×1, `registerEditorSuggest`×1
- **Static members / flags:** `MarkdownRenderer.render`×3, `Keymap.isModEvent`×1
- **CodeMirror / Lezer members:** `@codemirror/view`: `ViewPlugin`
- **`app.*` members in the public typings (17):** `app.workspace.getLeaf`×4, `app.metadataCache.getFileCache`×4, `app.vault.on`×4, `app.workspace.onLayoutReady`×3, `app.metadataCache.on`×3, `app.vault.getFileByPath`×2, `app.vault.getMarkdownFiles`×2, `app.workspace.getActiveFile`×1, `app.workspace.getLeavesOfType`×1, `app.metadataCache.getFirstLinkpathDest`×1, `app.metadataCache.offref`×1, `app.vault.cachedRead`×1, `app.vault.create`×1, `app.vault.offref`×1, `app.fileManager.processFrontMatter`×1, `app.loadLocalStorage`×1, `app.saveLocalStorage`×1
- **`app.*` members NOT in the public typings (1):** `app.metadataTypeManager`×1
- **Events subscribed (receiver known):** `vault:create`, `vault:delete`, `vault:rename`, `metadataCache:resolved`, `metadataCache:changed`
- **Literal facts** (a leading `~` means the value was resolved from a module-level constant, heuristic): command ids: `add-query-file-defaults-properties`, `edit-task`, `quick-search`, `toggle-done`; code-block languages: `tasks`
- **Globals (bare identifiers):** `process`×6, `createEl`×3, `createDiv`×2, `createFragment`×1, `createSpan`×1
- **`window.*` members of interest:** `window.moment`×51, `window.open`×2, `window.flatpickr`×1, `window.process`×1
- **DOM/prototype helpers (unambiguous names):** `createEl`×30, `createDiv`×24, `empty`×11, `addClass`×9, `createSpan`×8, `setText`×7, `appendText`×6, `isShown`×3, `addClasses`×2, `findAll`×1, `getAttr`×1, `removeClass`×1
- **Browser APIs needing a host decision:** navigator.userAgent×7, requestAnimationFrame×6, getComputedStyle×3, document.styleSheets×2, new Function()×2, process.* (Node global)×2, window.open×2, IntersectionObserver×1, MutationObserver×1, ResizeObserver×1, attachShadow (Shadow DOM)×1, navigator.clipboard×1, navigator.language(s)×1. HTTP: `requestUrl`×0, `fetch()`×0, XHR×0.
- **styles.css:** 230 rules, 147 classes (14 also defined by the host), 39 host variables read, 3 host variables overridden, 0 read but defined by neither.
<!--/GEN:plugin:obsidian-tasks-plugin-->

Tasks calls `app.metadataTypeManager.getAllProperties()` and `.setType(name, type)` during startup, inside a
`try`/`catch` (verified: read the site); absence logs an error and does not stop loading.

Smoke test: commands `obsidian-tasks-plugin:edit-task`, `:toggle-done`, `:quick-search`,
`:add-query-file-defaults-properties` exist; a note containing a `tasks` block with `not done` renders an element with
class `plugin-tasks-query-result` listing an open task from another note.

### 3.6 Kanban 2.0.51

<!--GEN:plugin:obsidian-kanban-->
- **`obsidian` exports used (26):** `Setting`×36, `moment`×35, `Platform`×15, `TFile`×12, `Vault`×7, `normalizePath`×7, `Menu`×6, `Notice`×6, `MarkdownView`×4, `TFolder`×4, `debounce`×3, `EditorSuggest`×2 (extends), `Keymap`×2, `getLinkpath`×2, `setIcon`×2, `Component`×1 (extends), `MarkdownRenderer`×1, `Modal`×1 (extends), `Plugin`×1 (extends), `PluginSettingTab`×1 (extends), `TextFileView`×1 (extends), `WorkspaceLeaf`×1, `htmlToMarkdown`×1, `parseLinktext`×1, `parseYaml`×1, `stringifyYaml`×1
- **Inherited `Plugin`/`Component` methods called from `onload` and the own methods it reaches (static):** `addCommand`×9, `registerEvent`×8, `register`×3, `registerDomEvent`×2, `registerEditorSuggest`×2, `addRibbonIcon`×1, `addSettingTab`×1, `getActiveViewOfType`×1, `loadData`×1, `registerView`×1, `saveData`×1
- **Static members / flags:** `Platform.isMobile`×10, `Vault.recurseChildren`×7, `Platform.isPhone`×3, `Keymap.isModEvent`×2, `Platform.isDesktopApp`×2, `moment.isMoment`×2, `MarkdownRenderer.render`×1, `WorkspaceLeaf.prototype`×1, `moment.locale`×1
- **CodeMirror / Lezer members:** `@codemirror/state`: `Prec`, `EditorSelection`, `StateField`; `@codemirror/view`: `EditorView`, `Decoration`, `MatchDecorator`, `ViewPlugin`, `WidgetType`, `keymap`, `placeholder`; `@codemirror/commands`: `insertBlankLine`
- **Node / Electron requires:** `electron`×2 (member; deferred; 1 near a platform check), `fs/promises`×1 (member; deferred), `path`×1 (member; deferred)
- **`app.*` members in the public typings (28):** `app.workspace.getActiveViewOfType`×11, `app.metadataCache.getFirstLinkpathDest`×10, `app.vault.getAbstractFileByPath`×6, `app.fileManager.generateMarkdownLink`×5, `app.vault.modify`×3, `app.workspace.activeEditor`×3, `app.workspace.getActiveFile`×3, `app.workspace.on`×3, `app.metadataCache.getFileCache`×3, `app.metadataCache.on`×3, `app.vault.createBinary`×2, `app.vault.getRoot`×2, `app.vault.on`×2, `app.workspace.getLeavesOfType`×2, `app.fileManager.getNewFileParent`×2, `app.vault.adapter`×1, `app.vault.createFolder`×1, `app.vault.read`×1, `app.workspace.getLeaf`×1, `app.workspace.handleLinkContextMenu`×1, `app.workspace.onLayoutReady`×1, `app.workspace.openLinkText`×1, `app.workspace.requestSaveLayout`×1, `app.workspace.setActiveLeaf`×1, `app.workspace.splitActiveLeaf`×1, `app.workspace.trigger`×1, `app.metadataCache.getCache`×1, `app.fileManager.processFrontMatter`×1
- **`app.*` members NOT in the public typings (19):** `app.plugins.plugins`×8, `app.plugins.getPlugin`×7, `app.internalPlugins.plugins`×6, `app.foldManager`×5, `app.plugins.enabledPlugins`×5, `app.vault.getConfig`×4, `app.vault.getAvailablePathForAttachments`×3, `app.dragManager`×2, `app.mobileToolbar`×2, `app.internalPlugins.getPluginById`×2, `app.fileManager.createNewMarkdownFile`×2, `app.mobileNavbar`×1, `app.vault.config`×1, `app.workspace.editorSuggest`×1, `app.workspace.floatingSplit`×1, `app.workspace.handleExternalLinkContextMenu`×1, `app.workspace.registerHoverLinkSource`×1, `app.workspace.unregisterHoverLinkSource`×1, `app.vault.adapter.basePath`×1
- **Events subscribed (receiver known):** `workspace:window-open`, `workspace:window-close`, `workspace:file-menu`, `vault:rename`, `vault:modify`, `metadataCache:changed`, `metadataCache:dataview:metadata-change`, `metadataCache:dataview:api-ready`
- **Events it triggers itself:** `workspace:hover-link`
- **Literal facts** (a leading `~` means the value was resolved from a module-level constant, heuristic): command ids: `add-kanban-lane`, `archive-completed-cards`, `convert-to-kanban`, `create-new-kanban-board`, `open-board-settings`, `toggle-kanban-view`, `view-board`, `view-list`, `view-table`; view types: `~kanban`; ribbon icons: `~lucide-trello`; vault config keys read: `rightToLeft`, `smartIndentList`, `useMarkdownLinks`, `useTab`; other plugins probed: `periodic-notes`, `calendar`, `global-search`, `daily-notes`
- **Globals (bare identifiers):** `activeWindow`×34, `app`×33, `Buffer`×5, `createDiv`×4, `createFragment`×4, `activeDocument`×2, `process`×2, `createSpan`×1
- **`window.*` members of interest:** `window.flatpickr`×125, `window.app`×24, `window.moment`×11, `window.CodeMirrorAdapter`×1, `window.DataviewAPI`×1, `window.localStorage`×1, `window.matchMedia`×1, `window.open`×1
- **DOM/prototype helpers (unambiguous names):** `createEl`×36, `empty`×13, `addClass`×10, `appendText`×10, `hasClass`×10, `removeClass`×6, `setAttr`×6, `createDiv`×5, `getAttr`×5, `setCssProps`×3, `toggleVisibility`×3, `createSpan`×2, `getText`×2, `toggleClass`×2, `addClasses`×1, `detach`×1, `findAll`×1, `onClickEvent`×1, `onNodeInserted`×1, `onWindowMigrated`×1, `setText`×1
- **Browser APIs needing a host decision:** requestAnimationFrame×16, getComputedStyle×7, navigator.userAgent×7, Buffer (Node global)×4, IntersectionObserver×2, ResizeObserver×2, document.styleSheets×2, navigator.clipboard×2, new Function()×2, performance.now×2, DOMParser×1, FileReader×1, localStorage×1, matchMedia×1, process.* (Node global)×1, window.open×1. HTTP: `requestUrl`×0, `fetch()`×0, XHR×0.
- **styles.css:** 464 rules, 233 classes (29 also defined by the host), 45 host variables read, 14 host variables overridden, 5 read but defined by neither.
<!--/GEN:plugin:obsidian-kanban-->

Kanban wraps host methods in place and expects the originals to exist and to be called with the host object as `this`
(verified: read `registerMonkeyPatches`): `app.commands.executeCommand(command)`, `app.workspace.setActiveLeaf(...)`,
`WorkspaceLeaf.prototype.detach()`, `WorkspaceLeaf.prototype.setViewState(viewState, ...)`. `setViewState` must
therefore be a real prototype method that every leaf-opening path goes through; Kanban uses it to swap `markdown` for
`kanban` when the file's frontmatter has the key `kanban-plugin`.

Smoke test: view type `kanban` is registered; `obsidian-kanban:create-new-kanban-board` creates a note whose
frontmatter has `kanban-plugin` and opens it in a leaf with `data-type="kanban"`.

### 3.7 Style Settings 1.0.9

<!--GEN:plugin:obsidian-style-settings-->
- **`obsidian` exports used (11):** `Setting`×14, `debounce`×4, `ButtonComponent`×3, `Component`×2 (extends), `Modal`×2 (extends), `TextAreaComponent`×2, `ItemView`×1 (extends), `MarkdownRenderer`×1, `Plugin`×1 (extends), `PluginSettingTab`×1 (extends), `setIcon`×1
- **Inherited `Plugin`/`Component` methods called from `onload` and the own methods it reaches (static):** `addCommand`×2, `registerEvent`×2, `addSettingTab`×1, `registerView`×1
- **Static members / flags:** `MarkdownRenderer.renderMarkdown`×1
- **`app.*` members in the public typings (6):** `app.workspace.getLeavesOfType`×3, `app.workspace.on`×3, `app.workspace.detachLeavesOfType`×1, `app.workspace.getLeaf`×1, `app.workspace.onLayoutReady`×1, `app.workspace.trigger`×1
- **`app.*` members NOT in the public typings (2):** `app.plugins.plugins`×2, `app.commands.removeCommand`×1
- **Events subscribed (receiver known):** `workspace:css-change`, `workspace:parse-style-settings`, `workspace:settings-search-loaded`
- **Events it triggers itself:** `workspace:css-change`
- **Literal facts** (a leading `~` means the value was resolved from a module-level constant, heuristic): command ids: `show-style-settings-leaf` (+1 with non-literal id); view types: `~style-settings`
- **Globals (bare identifiers):** `activeWindow`×7, `createEl`×5, `createFragment`×2, `createSpan`×2
- **`window.*` members of interest:** `window.SettingsSearch`×3, `window.localStorage`×1
- **DOM/prototype helpers (unambiguous names):** `createDiv`×19, `createEl`×10, `addClass`×6, `removeClasses`×6, `empty`×5, `setText`×3, `createSpan`×2, `appendText`×1, `onClickEvent`×1, `removeClass`×1, `toggleClass`×1
- **Browser APIs needing a host decision:** requestAnimationFrame×10, getComputedStyle×3, FileReader×1, document.execCommand×1, document.styleSheets×1, localStorage×1. HTTP: `requestUrl`×0, `fetch()`×0, XHR×0.
- **Body class operations:** `add:css-settings-manager`, `remove:css-settings-manager`
- **styles.css:** 105 rules, 55 classes (8 also defined by the host), 11 host variables read, 0 host variables overridden, 2 read but defined by neither.
<!--/GEN:plugin:obsidian-style-settings-->

How it finds settings (verified: read the parse routine): on `css-change`, and on the custom event
`parse-style-settings`, it walks `document.styleSheets`, takes each sheet's `ownerNode.textContent`, and parses the
`/* @settings … */` comment blocks. It then removes its previous commands through `app.commands.removeCommand(id)`,
registers a command `style-settings-class-toggle-<section id>-<setting id>` for each class toggle that asks for one, and
writes classes and CSS variables onto `document.body`.
`settings-search-loaded` and `app.plugins.plugins["settings-search"]` belong to an optional third plugin.

Smoke test: view type `style-settings` is registered; `body` has class `css-settings-manager`;
`obsidian-style-settings:show-style-settings-leaf` opens the view; with Minimal enabled the view lists the three
Minimal sections (269 entries, 43 of them headings).

### 3.8 Copilot 4.2.0

<!--GEN:plugin:copilot-->
- **`obsidian` exports used (29):** `Notice`×252, `TFile`×142, `TFolder`×39, `normalizePath`×32, `Platform`×25, `MarkdownView`×20, `requestUrl`×20, `FileSystemAdapter`×17, `Modal`×15 (extends), `ItemView`×10 (extends), `FuzzySuggestModal`×8 (extends), `Component`×7, `parseYaml`×7, `MarkdownRenderer`×5, `Keymap`×3, `getAllTags`×3, `FileView`×2, `Menu`×2, `Scope`×2, `editorInfoField`×2, `getFrontMatterInfo`×2, `Plugin`×1 (extends), `PluginSettingTab`×1 (extends), `Setting`×1, `SuggestModal`×1 (extends), `addIcon`×1, `apiVersion`×1, `prepareFuzzySearch`×1, `stringifyYaml`×1
- **Inherited `Plugin`/`Component` methods called from `onload` and the own methods it reaches (static):** `register`×9, `registerEvent`×5, `registerEditorExtension`×2, `addRibbonIcon`×1, `addSettingTab`×1, `loadData`×1, `registerInterval`×1, `registerObsidianProtocolHandler`×1, `registerView`×1, `unload`×1
- **Static members / flags:** `Platform.isMobile`×17, `Platform.isMacOS`×5, `Keymap.isModEvent`×3, `MarkdownRenderer.renderMarkdown`×3, `MarkdownRenderer.render`×2, `Platform.isDesktopApp`×1, `Platform.isIosApp`×1, `Platform.isWin`×1
- **CodeMirror / Lezer members:** `@codemirror/view`: `EditorView`, `Decoration`, `ViewPlugin`, `BlockType`; `@codemirror/state`: `StateEffect`, `EditorSelection`, `StateField`
- **Node / Electron requires:** `path`×83 (bare+helper:Ce; deferred), `fs`×58 (bare+helper:Ce; deferred), `os`×30 (bare+helper:Ce; deferred), `fs/promises`×28 (bare+helper:Ce; deferred), `crypto`×21 (bare+helper:Ce; deferred), `child_process`×20 (bare+helper:Ce; deferred), `util`×10 (bare+member+helper:Ce; deferred; 1 in try), `node:fs`×8 (bare+import(); deferred; 1 near a platform check), `node:path`×6 (bare+import(); deferred), `electron`×4 (bare; deferred; 4 in try), `events`×3 (bare+helper:Ce; deferred), `node:process`×2 (bare; deferred), `async_hooks`×2 (bare; deferred), `readline`×2 (bare+helper:Ce; deferred), `stream`×2 (helper:Ce; deferred), `<dynamic>`×1 (bare; deferred), `node:os`×1 (bare; deferred), `buffer`×1 (bare; deferred), `net`×1 (bare; deferred), `url`×1 (bare; deferred), `string_decoder`×1 (bare; deferred), `tls`×1 (helper:Ce; deferred), `module`×1 (helper:Ce; deferred), `http`×1 (helper:Ce; deferred), `https`×1 (helper:Ce; deferred), `zlib`×1 (helper:Ce; deferred)
- **`app.*` members in the public typings (64):** `app.vault.getAbstractFileByPath`×116, `app.vault.adapter`×65, `app.metadataCache.getFileCache`×34, `app.vault.on`×33, `app.workspace.getActiveFile`×24, `app.workspace.getLeavesOfType`×24, `app.vault.read`×22, `app.metadataCache.getFirstLinkpathDest`×19, `app.vault.adapter.exists`×19, `app.vault.getMarkdownFiles`×17, `app.vault.cachedRead`×16, `app.vault.off`×16, `app.fileManager.processFrontMatter`×16, `app.workspace.getActiveViewOfType`×15, `app.vault.create`×15, `app.workspace.getLeaf`×13, `app.workspace.on`×12, `app.vault.getFiles`×10, `app.vault.modify`×10, `app.workspace.revealLeaf`×9, `app.metadataCache.on`×7, `app.vault.offref`×7, `app.vault.adapter.read`×7, `app.vault.adapter.write`×6, `app.vault.createBinary`×5, `app.vault.getName`×5, `app.saveLocalStorage`×5, `app.metadataCache.offref`×4, `app.workspace.getMostRecentLeaf`×4, `app.workspace.offref`×4, `app.vault.configDir`×4, `app.metadataCache.fileToLinktext`×3, `app.metadataCache.off`×3, `app.vault.getAllLoadedFiles`×3, `app.vault.getResourcePath`×3, `app.vault.process`×3, `app.vault.rename`×3, `app.vault.adapter.readBinary`×3, `app.loadLocalStorage`×3, `app.secretStorage`×3, `app.metadataCache.getCache`×2, `app.workspace.detachLeavesOfType`×2, `app.workspace.onLayoutReady`×2, `app.workspace.openLinkText`×2, `app.workspace.setActiveLeaf`×2, `app.vault.getRoot`×2, `app.vault.readBinary`×2, `app.keymap`×2, `app.metadataCache.resolvedLinks`×1, `app.workspace.containerEl`×1, `app.workspace.getLastOpenFiles`×1, `app.workspace.getRightLeaf`×1, `app.workspace.iterateAllLeaves`×1, `app.workspace.trigger`×1, `app.vault.createFolder`×1, `app.vault.modifyBinary`×1, `app.vault.adapter.list`×1, `app.vault.adapter.mkdir`×1, `app.vault.adapter.remove`×1, `app.vault.adapter.rename`×1, `app.scope`×1, `app.fileManager.getAvailablePathForAttachment`×1, `app.fileManager.renameFile`×1, `app.fileManager.trashFile`×1
- **`app.*` members NOT in the public typings (7):** `app.metadataCache.getBacklinksForFile`×5, `app.internalPlugins.getPluginById`×2, `app.setting.close`×2, `app.commands.executeCommandById`×2, `app.metadataCache.isUserIgnored`×1, `app.dragManager`×1, `app.plugins.plugins`×1
- **Events subscribed (receiver known):** `workspace:active-leaf-change`, `workspace:layout-change`, `workspace:editor-menu`, `vault:create`, `vault:delete`, `vault:modify`, `vault:rename`, `metadataCache:changed`, `metadataCache:resolved`
- **Events it triggers itself:** `workspace:file-menu`
- **Literal facts** (a leading `~` means the value was resolved from a module-level constant, heuristic): command ids: `~start-chat-with-teammate` (+6 with non-literal id); view types: `~copilot-agent-chat-view`, `~copilot-chat-view`, `~copilot-plan-preview-view`, `~copilot-relevant-notes-view`, `~copilot-turn-diff-view`, `~obsidian-copilot-apply-view`; protocol actions: `copilot-chat`; vault config keys read: `userIgnoreFilters`; other plugins probed: `copilot`, `dataview`, `~obsidian-excalidraw-plugin`; `app.loadLocalStorage` keys: `~obsidian-copilot:device-id:v1`, `~copilot-chat-tabs`, `~copilot-search-ai-boost`, `~copilot:home-chat-filter:v1`, `~obsidian-copilot:legacy-index-cleanup:v1`, `~obsidian-copilot:license-state:v1`
- **Globals (bare identifiers):** `Buffer`×54, `activeDocument`×14, `createDiv`×1, `createEl`×1, `createFragment`×1
- **`window.*` members of interest:** `window.process`×37, `window.open`×10, `window.Deno`×9, `window.trustedTypes`×3, `window.matchMedia`×1
- **DOM/prototype helpers (unambiguous names):** `createSpan`×30, `createDiv`×25, `createEl`×22, `empty`×22, `addClass`×12, `setCssProps`×11, `setText`×8, `detach`×7, `isShown`×5, `addClasses`×4, `hasClass`×2, `setAttr`×2, `toggleClass`×2, `onWindowMigrated`×1
- **Browser APIs needing a host decision:** process.* (Node global)×302, TextDecoder/TextEncoder×55, Buffer (Node global)×46, AbortController×40, ReadableStream×37, navigator.userAgent×25, requestAnimationFrame×25, structuredClone×25, Blob×23, getComputedStyle×23, ResizeObserver×17, performance.now×15, MutationObserver×12, crypto.randomUUID×10, navigator.clipboard×10, window.open×10, IntersectionObserver×8, fetch()×6, crypto.subtle×5, DOMParser×4, FileReader×4, crypto.getRandomValues×4, navigator.platform×4, matchMedia×3, new Function()×3, AudioContext×2, MessageChannel×2, __dirname / __filename×2, window.fetch / globalThis.fetch×2, CompressionStream×1, URL.createObjectURL×1, XMLHttpRequest×1, document.execCommand×1, navigator.language(s)×1. HTTP: `requestUrl`×20, `fetch()`×6, XHR×1.
- **Body class operations:** `add:block-interactivity-`, `hasClass:theme-dark`, `remove:block-interactivity-`
- **styles.css:** 1319 rules, 1108 classes (21 also defined by the host), 99 host variables read, 2 host variables overridden, 13 read but defined by neither.
<!--/GEN:plugin:copilot-->

Command ids come from a constant table and are not statically listable; the smoke test uses view types instead.

Which view types exist depends on the platform predicate (verified: read both lists). Without it Copilot registers
`copilot-chat-view`, `obsidian-copilot-apply-view` and `copilot-relevant-notes-view`; with it, additionally
`copilot-agent-chat-view`, `copilot-agent-sessions-sidebar`, `copilot-plan-preview-view` and `copilot-turn-diff-view`.
`onload` starts an asynchronous `initialize()`; if that rejects, Copilot shows the notice "Copilot failed to start…"
and unloads itself (verified: read the site).

Smoke test, mobile profile: `onload` resolves and no "Copilot failed to start" notice appears after startup settles;
no Node module is required; the three non-desktop view types are registered and `copilot-agent-chat-view` is not;
protocol action `copilot-chat` is registered; opening `copilot-chat-view` mounts content in the leaf.

### 3.9 Minimal 9.1.4 (theme)

<!--GEN:css:minimal:counts-->
944 rules; 556 distinct classes (269 host-defined, 287 not); 412 variables defined (239 override host variables); 220 variables read.
<!--/GEN:css:minimal:counts-->

Style Settings metadata in `theme.css`: <!--GEN:css:minimal:ss-->
3 blocks (Minimal, Minimal Cards, Minimal Advanced Settings), 269 settings: `variable-themed-color`×92, `heading`×43, `class-toggle`×38, `variable-text`×31, `variable-select`×22, `variable-number-slider`×21, `class-select`×12, `variable-number`×7
<!--/GEN:css:minimal:ss-->

Smoke test: `theme.css` is in a `<style>` element; a variable Minimal overrides (appendix A.1) resolves on `body` to
Minimal's value in both `theme-dark` and `theme-light`; Style Settings reports three parsed blocks and no parse errors.

## 4. Merged priority lists

Tiers follow the brief: tier 0 = needed to evaluate the bundle, construct the plugin and run `onload`; tier 1 = used by
two or more plugins; tier 2 = the rest. **Tier 0 is inferred statically and is a lower bound**: it contains superclasses
of `class … extends`, references in code that runs at evaluation time, and references inside `onload` plus the methods
of the same class that `onload` reaches through `this.method()`. Code reached through other objects is not followed.

### 4.1 Modules

<!--GEN:modules-->
| Module | Plugins | `require` sites | Eager at load in | Used by |
|---|---|---|---|---|
| `obsidian` | 8 | 323 | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot |
| `@codemirror/view` | 4 | 9 | Dataview, Tasks, Kanban, Copilot | Dataview, Tasks, Kanban, Copilot |
| `@codemirror/state` | 4 | 8 | Dataview, Templater, Kanban, Copilot | Dataview, Templater, Kanban, Copilot |
| `path` | 2 | 84 | – | Kanban, Copilot |
| `fs/promises` | 2 | 29 | – | Kanban, Copilot |
| `child_process` | 2 | 21 | – | Templater, Copilot |
| `util` | 2 | 11 | – | Templater, Copilot |
| `electron` | 2 | 6 | – | Kanban, Copilot |
| `<dynamic>` | 2 | 2 | – | Templater, Copilot |
| `@codemirror/language` | 2 | 2 | Dataview, Templater | Dataview, Templater |
| `fs` | 1 | 58 | – | Copilot |
| `os` | 1 | 30 | – | Copilot |
| `crypto` | 1 | 21 | – | Copilot |
| `node:fs` | 1 | 8 | – | Copilot |
| `node:path` | 1 | 6 | – | Copilot |
| `events` | 1 | 3 | – | Copilot |
| `async_hooks` | 1 | 2 | – | Copilot |
| `node:process` | 1 | 2 | – | Copilot |
| `readline` | 1 | 2 | – | Copilot |
| `stream` | 1 | 2 | – | Copilot |
| `@codemirror/commands` | 1 | 1 | Kanban | Kanban |
| `buffer` | 1 | 1 | – | Copilot |
| `http` | 1 | 1 | – | Copilot |
| `https` | 1 | 1 | – | Copilot |
| `module` | 1 | 1 | – | Copilot |
| `net` | 1 | 1 | – | Copilot |
| `node:os` | 1 | 1 | – | Copilot |
| `string_decoder` | 1 | 1 | – | Copilot |
| `tls` | 1 | 1 | – | Copilot |
| `url` | 1 | 1 | – | Copilot |
| `zlib` | 1 | 1 | – | Copilot |
<!--/GEN:modules-->

`<dynamic>` is a `require` whose argument is not a literal (Copilot's Node helper, Templater's user-script loader).
Obsidian 1.15.1 itself names 19 `@codemirror/*` packages and `@lezer/common` in its bundle (verified: string search);
the set needs only the four `@codemirror/*` packages above.

Module object shape, as far as the bundles constrain it:

- **Templater** wraps every `require("obsidian")` in an interop helper that builds a new object from
  `Object.getOwnPropertyNames(module)`, skipping `default`, with one getter per name; it adds `default` as the module
  itself unless the module has `__esModule` and a `default` key (verified: read the helper). Exports must therefore be
  **own** properties: a Proxy that answers only through a `get` trap yields an empty module there.
- **Calendar** passes the module through a helper that returns the module if it has a `default` key and `{ default:
  module }` otherwise, then reads `Notice`, `TFile`, `Vault` and `normalizePath` from `.default` (verified: read
  the helper and the four uses). The `obsidian` module object must **not** have a `default` key unless that key
  carries every export.
- **Voice, Dataview, Tasks, Kanban, Style Settings, Copilot** use the required object directly (verified: alias forms
  in the scan; no wrapper around `require("obsidian")`).
- Export shape differs too: Calendar and Dataview assign the plugin class to `module.exports` (verified); Templater
  defines `exports.default` (verified). For the remaining five the form was not read; accept both.

### 4.2 `obsidian` exports

<!--GEN:exports:counts-->
55 distinct exports are referenced by the eight plugins: 26 in tier 0, 19 in tier 1, 10 in tier 2. Not in the public typings: 0.
<!--/GEN:exports:counts-->

**Tier 0**

<!--GEN:exports:tier0-->
| Export | Kind | Plugins | Refs | Used by | Subclassed by | Load-path for |
|---|---|---|---|---|---|---|
| `Plugin` | class | 8 | 8 | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot |
| `PluginSettingTab` | class | 8 | 8 | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot |
| `TFile` | class | 7 | 185 | Voice, Dataview, Templater, Calendar, Tasks, Kanban, Copilot |  | Kanban, Copilot |
| `Modal` | class | 7 | 36 | Voice, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | Voice, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | Voice, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot |
| `Notice` | class | 6 | 307 | Voice, Templater, Calendar, Tasks, Kanban, Copilot |  | Templater, Copilot |
| `MarkdownView` | class | 6 | 39 | Voice, Dataview, Templater, Tasks, Kanban, Copilot |  | Dataview, Kanban |
| `normalizePath` | fn/value | 5 | 62 | Voice, Templater, Calendar, Kanban, Copilot |  | Copilot |
| `TFolder` | class | 5 | 56 | Voice, Dataview, Templater, Kanban, Copilot |  | Kanban |
| `Platform` | const | 5 | 51 | Voice, Dataview, Templater, Kanban, Copilot |  | Kanban |
| `Component` | class | 5 | 18 | Dataview, Tasks, Kanban, StyleSettings, Copilot | Dataview, Kanban, StyleSettings | Dataview, Kanban, StyleSettings |
| `Menu` | class | 5 | 13 | Voice, Calendar, Tasks, Kanban, Copilot | Tasks | Tasks |
| `debounce` | fn/value | 5 | 13 | Dataview, Templater, Tasks, Kanban, StyleSettings |  | Dataview, Kanban |
| `ItemView` | class | 4 | 13 | Voice, Calendar, StyleSettings, Copilot | Voice, Calendar, StyleSettings, Copilot | Voice, Calendar, StyleSettings, Copilot |
| `EditorSuggest` | class | 3 | 4 | Templater, Tasks, Kanban | Templater, Tasks, Kanban | Templater, Tasks, Kanban |
| `SuggestModal` | class | 3 | 3 | Voice, Tasks, Copilot | Voice, Tasks, Copilot | Voice, Tasks, Copilot |
| `moment` | fn/value | 2 | 46 | Templater, Kanban |  | Kanban |
| `FileSystemAdapter` | class | 2 | 19 | Templater, Copilot |  | Copilot |
| `FuzzySuggestModal` | class | 2 | 10 | Templater, Copilot | Templater, Copilot | Templater, Copilot |
| `MarkdownRenderChild` | class | 2 | 5 | Dataview, Tasks | Dataview, Tasks | Dataview, Tasks |
| `getLinkpath` | fn/value | 2 | 3 | Tasks, Kanban |  | Tasks |
| `ConfirmationModal` | class | 2 | 2 | Templater, Tasks | Templater | Templater |
| `addIcon` | fn/value | 2 | 2 | Templater, Copilot |  | Templater, Copilot |
| `AbstractInputSuggest` | class | 1 | 3 | Templater | Templater | Templater |
| `SettingPage` | class | 1 | 1 | Templater | Templater | Templater |
| `TextFileView` | class | 1 | 1 | Kanban | Kanban | Kanban |
| `WorkspaceLeaf` | class | 1 | 1 | Kanban |  | Kanban |
<!--/GEN:exports:tier0-->

**Tier 1**

<!--GEN:exports:tier1-->
| Export | Kind | Plugins | Refs | Used by | Subclassed by | Load-path for |
|---|---|---|---|---|---|---|
| `Setting` | class | 8 | 135 | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot |  |  |
| `MarkdownRenderer` | class | 6 | 14 | Voice, Dataview, Tasks, Kanban, StyleSettings, Copilot |  |  |
| `setIcon` | fn/value | 5 | 49 | Voice, Templater, Tasks, Kanban, StyleSettings |  |  |
| `requestUrl` | fn/value | 3 | 31 | Voice, Templater, Copilot |  |  |
| `ButtonComponent` | class | 3 | 18 | Templater, Tasks, StyleSettings |  |  |
| `Vault` | class | 3 | 10 | Templater, Calendar, Kanban |  |  |
| `parseYaml` | fn/value | 3 | 9 | Templater, Kanban, Copilot |  |  |
| `editorInfoField` | fn/value | 3 | 8 | Dataview, Tasks, Copilot |  |  |
| `Keymap` | class | 3 | 6 | Tasks, Kanban, Copilot |  |  |
| `TextAreaComponent` | class | 3 | 5 | Templater, Tasks, StyleSettings |  |  |
| `getAllTags` | fn/value | 3 | 5 | Templater, Tasks, Copilot |  |  |
| `prepareFuzzySearch` | fn/value | 3 | 3 | Templater, Tasks, Copilot |  |  |
| `stringifyYaml` | fn/value | 3 | 3 | Templater, Kanban, Copilot |  |  |
| `FileView` | class | 2 | 4 | Calendar, Copilot |  |  |
| `getFrontMatterInfo` | fn/value | 2 | 4 | Templater, Copilot |  |  |
| `TextComponent` | class | 2 | 3 | Templater, Tasks |  |  |
| `getLanguage` | fn/value | 2 | 2 | Templater, Tasks |  |  |
| `parseFrontMatterTags` | fn/value | 2 | 2 | Calendar, Tasks |  |  |
| `parseLinktext` | fn/value | 2 | 2 | Templater, Kanban |  |  |
<!--/GEN:exports:tier1-->

**Tier 2**

<!--GEN:exports:tier2-->
| Export | Kind | Plugins | Refs | Used by | Subclassed by | Load-path for |
|---|---|---|---|---|---|---|
| `editorLivePreviewField` | fn/value | 1 | 3 | Dataview |  |  |
| `Scope` | class | 1 | 2 | Copilot |  |  |
| `displayTooltip` | fn/value | 1 | 2 | Tasks |  |  |
| `setTooltip` | fn/value | 1 | 2 | Tasks |  |  |
| `SettingGroup` | class | 1 | 1 | Templater |  |  |
| `apiVersion` | fn/value | 1 | 1 | Copilot |  |  |
| `htmlToMarkdown` | fn/value | 1 | 1 | Kanban |  |  |
| `prepareSimpleSearch` | fn/value | 1 | 1 | Tasks |  |  |
| `resolveSubpath` | fn/value | 1 | 1 | Templater |  |  |
| `sanitizeHTMLToDom` | fn/value | 1 | 1 | Tasks |  |  |
<!--/GEN:exports:tier2-->

Class identity matters where plugins test `instanceof`: <!--GEN:exports:instanceof-->
`TFile` (7: Voice, Dataview, Templater, Calendar, Tasks, Kanban, Copilot), `MarkdownView` (6: Voice, Dataview, Templater, Tasks, Kanban, Copilot), `TFolder` (5: Voice, Dataview, Templater, Kanban, Copilot), `FileSystemAdapter` (2: Templater, Copilot), `FileView` (1: Calendar)
<!--/GEN:exports:instanceof-->

Constructed directly with `new`: <!--GEN:exports:new-->
`Setting` (8), `Notice` (6), `Menu` (5), `ButtonComponent` (3), `Component` (3), `TextAreaComponent` (3), `TextComponent` (2), `MarkdownRenderChild` (2), `Scope` (1), `ConfirmationModal` (1), `Modal` (1), `SettingGroup` (1)
<!--/GEN:exports:new-->

Static members and flags read through the export: <!--GEN:exports:statics-->
`MarkdownRenderer.render` (5: Voice, Dataview, Tasks, Kanban, Copilot), `Platform.isMobile` (4: Voice, Templater, Kanban, Copilot), `Vault.recurseChildren` (3: Templater, Calendar, Kanban), `Keymap.isModEvent` (3: Tasks, Kanban, Copilot), `MarkdownRenderer.renderMarkdown` (3: Dataview, StyleSettings, Copilot), `Platform.isDesktopApp` (3: Templater, Kanban, Copilot), `Platform.isMacOS` (2: Dataview, Copilot), `Platform.isPhone` (1: Kanban), `Platform.isDesktop` (1: Templater), `moment.duration` (1: Templater), `moment.isMoment` (1: Kanban), `Platform.isIosApp` (1: Copilot), `Platform.isWin` (1: Copilot), `WorkspaceLeaf.prototype` (1: Kanban), `moment.locale` (1: Kanban)
<!--/GEN:exports:statics-->

`SettingPage`, `ConfirmationModal` (since 1.13.0) and `SettingGroup` (since 1.11.0) are in tier 0 or tier 1 only because
of Templater 2.27.0; all three exist in the 1.15.1 bundle (verified: string search).

### 4.3 Inherited `Plugin` / `Component` methods on the load path

"On a load path" = called as `this.method(...)` from `onload` or from own methods `onload` reaches (inferred: static;
calls made through a helper object such as `this.plugin.addCommand` are missed). "Name used anywhere" = the method
name occurs as a property name somewhere in the bundle (receiver unknown), which is the safer column to build from;
names shared with the DOM or with plain objects (`removeChild`, `register`, `load`, `unload`) are inflated there.

<!--GEN:plugin:inherited-->
| Method | On a load path in (static) | Name used anywhere in | Plugins |
|---|---|---|---|
| `addSettingTab` | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | 8 |
| `loadData` | Voice, Dataview, Templater, Calendar, Tasks, Kanban, Copilot | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | 8 |
| `addCommand` | Voice, Dataview, Calendar, Kanban, StyleSettings | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | 8 |
| `registerEvent` | Dataview, Calendar, Kanban, StyleSettings, Copilot | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | 8 |
| `saveData` | Voice, Templater, Calendar, Kanban | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | 8 |
| `register` | Dataview, Calendar, Kanban, Copilot | Dataview, Templater, Calendar, Tasks, Kanban, Copilot | 6 |
| `removeChild` |  | Dataview, Calendar, Tasks, Kanban, StyleSettings, Copilot | 6 |
| `registerView` | Voice, Calendar, Kanban, StyleSettings, Copilot | Voice, Calendar, Kanban, StyleSettings, Copilot | 5 |
| `addRibbonIcon` | Voice, Templater, Kanban, Copilot | Voice, Templater, Kanban, Copilot | 4 |
| `registerEditorExtension` | Dataview, Tasks, Copilot | Dataview, Templater, Tasks, Copilot | 4 |
| `addChild` | Dataview | Dataview, Tasks, Kanban, StyleSettings | 4 |
| `unload` | Copilot | Dataview, Tasks, Kanban, Copilot | 4 |
| `registerEditorSuggest` | Tasks, Kanban | Templater, Tasks, Kanban | 3 |
| `registerDomEvent` | Kanban | Voice, Kanban, Copilot | 3 |
| `registerInterval` | Copilot | Voice, Dataview, Copilot | 3 |
| `registerMarkdownPostProcessor` | Dataview | Dataview, Templater, Tasks | 3 |
| `removeCommand` |  | Templater, StyleSettings, Copilot | 3 |
| `registerMarkdownCodeBlockProcessor` | Dataview | Dataview, Tasks | 2 |
| `registerObsidianProtocolHandler` | Copilot | Copilot | 1 |
| `addStatusBarItem` |  | Voice | 1 |
| `registerCliHandler` |  | Templater | 1 |
| `registerHoverLinkSource` |  | Kanban | 1 |
<!--/GEN:plugin:inherited-->

Declared on `Plugin`/`Component` in the typings and not used by name in any of the eight bundles:
<!--GEN:plugin:inherited:unused-->
`registerExtensions`, `registerPropertyType`, `registerBasesView`
<!--/GEN:plugin:inherited:unused-->

Inherited members reached through `this` inside classes that directly extend an `obsidian` export. The number is how
many plugins use the member that way; members a subclass defines or assigns itself are excluded (inferred: pattern
match on `this.<name>` in the class body, so `this` inside a non-arrow callback is attributed to the class).

<!--GEN:this:typed-->
| Base class | Subclassed by | Inherited members used through `this` (plugins) |
|---|---|---|
| `Plugin` | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | `app` (8), `addSettingTab` (8), `loadData` (7), `saveData` (6), `addCommand` (5), `registerEvent` (5), `registerView` (5), `manifest` (4), `register` (4), `addRibbonIcon` (4), `registerEditorExtension` (3), `registerEditorSuggest` (2), `registerDomEvent` (1), `addChild` (1), `registerInterval` (1), `registerMarkdownCodeBlockProcessor` (1), `registerMarkdownPostProcessor` (1), `registerObsidianProtocolHandler` (1), `unload` (1) |
| `PluginSettingTab` | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | `containerEl` (5), `app` (4), `update` (2), `refreshDomState` (1) |
| `Modal` | Voice, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot | `close` (6), `contentEl` (5), `app` (4), `titleEl` (4), `setTitle` (3), `modalEl` (3), `scope` (1), `containerEl` (1), `open` (1) |
| `ItemView` | Voice, Calendar, StyleSettings, Copilot | `contentEl` (4), `app` (3), `registerEvent` (3), `registerDomEvent` (2), `containerEl` (1), `leaf` (1), `addChild` (1), `registerInterval` (1) |
| `Component` | Dataview, Kanban, StyleSettings | `addChild` (2), `registerEvent` (1), `register` (1), `load` (1), `registerInterval` (1), `removeChild` (1), `unload` (1) |
| `EditorSuggest` | Templater, Tasks, Kanban | `context` (2), `scope` (1), `app` (1) |
| `SuggestModal` | Voice, Tasks, Copilot | `setPlaceholder` (3), `inputEl` (2), `app` (1), `modalEl` (1), `setInstructions` (1) |
| `FuzzySuggestModal` | Templater, Copilot | `app` (2), `setPlaceholder` (2), `containerEl` (1), `inputEl` (1), `open` (1), `close` (1), `onChooseSuggestion` (1), `setInstructions` (1) |
| `MarkdownRenderChild` | Dataview, Tasks | `containerEl` (2), `registerEvent` (2), `register` (1) |
| `AbstractInputSuggest` | Templater | `close` (1), `setValue` (1), `app` (1) |
| `ConfirmationModal` | Templater | `contentEl` (1), `addButton` (1), `addCancelButton` (1), `addCheckbox` (1), `modalEl` (1), `setTitle` (1) |
| `Menu` | Tasks | `addItem` (1), `addSeparator` (1) |
| `SettingPage` | Templater | `containerEl` (1) |
| `TextFileView` | Kanban | `file` (1), `leaf` (1), `addAction` (1), `app` (1), `containerEl` (1), `addChild` (1), `register` (1), `removeChild` (1), `requestSave` (1) |
<!--/GEN:this:typed-->

Reached through `this` in such classes but declared neither in the typings nor by the subclass:
<!--GEN:this:untyped-->
`Plugin`: `id` (Kanban), `getActiveViewOfType` (Kanban), `view` (Kanban); `Component`: `_loaded` (Kanban), `destroy` (StyleSettings), `render` (StyleSettings); `EditorSuggest`: `suggestEl` (Kanban), `updatePosition` (Kanban); `MarkdownRenderChild`: `render` (Dataview); `Modal`: `renderContent` (Copilot)
<!--/GEN:this:untyped-->

Read by hand: `Component#_loaded` is Kanban checking that its plugin is still loaded. The three `Plugin#…` entries
come from Kanban's patches, where `this` is a leaf or the workspace, so the untyped member is **`WorkspaceLeaf#id`**.
`EditorSuggest#suggestEl` and `#updatePosition` are host internals Kanban uses to reposition its suggestion popup.
`render`, `destroy` and `renderContent` are methods of the plugins' own intermediate classes, not host members.

### 4.4 Member names matched against the typings

Minified code loses receivers, so this list matches **property names** used anywhere in a bundle against member names
declared on API classes in the typings (plus a few interfaces plugins fill in or read, such as `Command` and
`DataAdapter`). A match says the name is used, not which class it was called on; the subscript names up to three
declaring types. Generic names (`get`, `open`, `value`, …) and names that exist on built-in prototypes are excluded.

<!--GEN:names:counts-->
188 distinctive member names; 127 occur in two or more plugins.
<!--/GEN:names:counts-->

- **All 8 plugins:** <!--GEN:names:8-->
`workspace` <sub>App</sub>, `setName` <sub>Setting</sub>, `addCommand` <sub>Plugin</sub>, `registerEvent` <sub>Component</sub>, `addText` <sub>Setting</sub>, `saveData` <sub>Plugin</sub>, `addSettingTab` <sub>Plugin</sub>, `loadData` <sub>Plugin</sub>
<!--/GEN:names:8-->
- **7 plugins:** <!--GEN:names:7-->
`context` <sub>EditorSuggest</sub>, `setDesc` <sub>Setting</sub>, `addClass` <sub>ConfirmationModal/SettingGroup</sub>, `isMobile` <sub>Platform</sub>, `addToggle` <sub>Setting</sub>, `cachedRead` <sub>Vault</sub>, `onLayoutReady` <sub>Workspace</sub>
<!--/GEN:names:7-->
- **6 plugins:** <!--GEN:names:6-->
`getAbstractFileByPath` <sub>Vault</sub>, `addItem` <sub>Menu</sub>, `removeChild` <sub>Component</sub>, `getFileCache` <sub>MetadataCache</sub>, `inputEl` <sub>AbstractTextComponent/SuggestModal</sub>, `getFirstLinkpathDest` <sub>MetadataCache</sub>, `getLeavesOfType` <sub>Workspace</sub>, `fileManager` <sub>App</sub>, `openFile` <sub>WorkspaceLeaf</sub>
<!--/GEN:names:6-->
- **5 plugins:** <!--GEN:names:5-->
`metadataCache` <sub>App</sub>, `cancel` <sub>Debouncer</sub>, `addOption` <sub>DropdownComponent</sub>, `getActiveFile` <sub>Workspace</sub>, `setTooltip` <sub>ButtonComponent/ExtraButtonComponent/Setting</sub>, `addExtraButton` <sub>Setting/SettingGroup</sub>, `getActiveViewOfType` <sub>Workspace</sub>, `lineStart` <sub>MarkdownSectionInformation</sub>, `getLeaf` <sub>Workspace</sub>, `setViewState` <sub>WorkspaceLeaf</sub>, `addDropdown` <sub>Setting</sub>, `setHeading` <sub>Setting/SettingGroup</sub>, `getRoot` <sub>Vault/WorkspaceItem</sub>, `registerView` <sub>Plugin</sub>, `createFolder` <sub>Vault</sub>
<!--/GEN:names:5-->
- **4 plugins:** <!--GEN:names:4-->
`adapter` <sub>Vault</sub>, `setButtonText` <sub>ButtonComponent</sub>, `addChild` <sub>Component/MarkdownPostProcessorContext</sub>, `getMarkdownFiles` <sub>Vault</sub>, `offref` <sub>Events</sub>, `titleEl` <sub>Modal</sub>, `controlEl` <sub>Setting</sub>, `sourcePath` <sub>MarkdownPostProcessorContext</sub>, `listItems` <sub>CachedMetadata</sub>, `renderMarkdown` <sub>MarkdownRenderer</sub>, `getMode` <sub>MarkdownView</sub>, `registerEditorExtension` <sub>Plugin</sub>, `replaceRange` <sub>Editor</sub>, `addRibbonIcon` <sub>Plugin</sub>
<!--/GEN:names:4-->
- **3 plugins:** <!--GEN:names:3-->
`settingEl` <sub>Setting</sub>, `registerDomEvent` <sub>Component</sub>, `modalEl` <sub>Modal</sub>, `processFrontMatter` <sub>FileManager</sub>, `transaction` <sub>Editor</sub>, `addButton` <sub>ConfirmationModal/Setting</sub>, `setCta` <sub>ButtonComponent</sub>, `loadLocalStorage` <sub>App</sub>, `throw` <sub>RequestUrlParam</sub>, `addSeparator` <sub>Menu</sub>, `saveLocalStorage` <sub>App</sub>, `scrollIntoView` <sub>Editor</sub>, `descEl` <sub>Setting</sub>, `recurseChildren` <sub>Vault</sub>, `rerender` <sub>MarkdownPreviewView</sub>, `contentType` <sub>RequestUrlParam</sub>, `createBinary` <sub>Vault</sub>, `removeCommand` <sub>Plugin</sub>, `showAtMouseEvent` <sub>Menu</sub>, `getResourcePath` <sub>CapacitorAdapter/DataAdapter/FileSystemAdapter</sub>, `isModEvent` <sub>Keymap</sub>, `addSlider` <sub>Setting</sub>, `openLinkText` <sub>Workspace</sub>, `renameFile` <sub>FileManager</sub>, `setLimits` <sub>SliderComponent</sub>, `buttonEl` <sub>ButtonComponent</sub>, `getRightLeaf` <sub>Workspace</sub>, `isDesktopApp` <sub>Platform</sub>, `registerEditorSuggest` <sub>Plugin</sub>, `setClass` <sub>ButtonComponent/Setting</sub>, `showAtPosition` <sub>Menu</sub>, `registerInterval` <sub>Component</sub>, `registerMarkdownPostProcessor` <sub>Plugin</sub>, `unregister` <sub>Scope</sub>
<!--/GEN:names:3-->
- **2 plugins:** <!--GEN:names:2-->
`activeEditor` <sub>Workspace</sub>, `getBasePath` <sub>FileSystemAdapter</sub>, `getViewState` <sub>WorkspaceLeaf</sub>, `getFiles` <sub>Vault</sub>, `revealLeaf` <sub>Workspace</sub>, `lineEnd` <sub>MarkdownSectionInformation</sub>, `addAction` <sub>ItemView</sub>, `isMacOS` <sub>Platform</sub>, `onSelect` <sub>AbstractInputSuggest</sub>, `collapsed` <sub>WorkspaceMobileDrawer/WorkspaceSidedock</sub>, `detachLeavesOfType` <sub>Workspace</sub>, `getUnpinnedLeaf` <sub>Workspace</sub>, `nameEl` <sub>Setting</sub>, `splitActiveLeaf` <sub>Workspace</sub>, `contentStart` <sub>FrontMatterInfo</sub>, `getAllLoadedFiles` <sub>Vault</sub>, `layoutReady` <sub>Workspace</sub>, `listSelections` <sub>Editor</sub>, `resolvedLinks` <sub>MetadataCache</sub>, `emptyStateText` <sub>SuggestModal</sub>, `frontmatterLinks` <sub>CachedMetadata</sub>, `getCache` <sub>MetadataCache</sub>, `getNewFileParent` <sub>FileManager</sub>, `iterateAllLeaves` <sub>Workspace</sub>, `keymap` <sub>App</sub>, `modifyBinary` <sub>Vault</sub>, `replaceSelection` <sub>Editor</sub>, `setActiveLeaf` <sub>Workspace</sub>, `trashFile` <sub>FileManager</sub>, `updateOptions` <sub>Workspace</sub>, `activeLeaf` <sub>Workspace</sub>, `addCancelButton` <sub>ConfirmationModal</sub>, `addCheckbox` <sub>ConfirmationModal</sub>, `extraSettingsEl` <sub>ExtraButtonComponent</sub>, `getSectionInfo` <sub>MarkdownPostProcessorContext</sub>, `messageEl` <sub>Notice</sub>, `previewMode` <sub>MarkdownView</sub>, `registerMarkdownCodeBlockProcessor` <sub>Plugin</sub>, `setEphemeralState` <sub>View/WorkspaceLeaf</sub>, `setInstructions` <sub>EditorSuggest/SuggestModal</sub>
<!--/GEN:names:2-->
- **1 plugin (tier 2):** <!--GEN:names:1-->
`docId` <sub>MarkdownPostProcessorContext</sub>, `setErrorMessage` <sub>Setting</sub>, `getFullPath` <sub>CapacitorAdapter/FileSystemAdapter</sub>, `readBinary` <sub>CapacitorAdapter/DataAdapter/FileSystemAdapter</sub>, `getItemText` <sub>FuzzySuggestModal</sub>, `getSecret` <sub>SecretStorage</sub>, `getViewType` <sub>MarkdownView/View</sub>, `configDir` <sub>Vault</sub>, `generateMarkdownLink` <sub>FileManager</sub>, `rmdir` <sub>CapacitorAdapter/DataAdapter/FileSystemAdapter</sub>, `addMomentFormat` <sub>Setting</sub>, `getMostRecentLeaf` <sub>Workspace</sub>, `setDefaultFormat` <sub>MomentFormatComponent</sub>, `setSampleEl` <sub>MomentFormatComponent</sub>, `setStatus` <sub>DisplayValueComponent</sub>, `fileToLinktext` <sub>MetadataCache</sub>, `getFileByPath` <sub>Vault</sub>, `isPhone` <sub>Platform</sub>, `listEl` <sub>SettingGroup</sub>, `onPaneMenu` <sub>View</sub>, `refreshDomState` <sub>SettingTab</sub>, `secretStorage` <sub>App</sub>, `setSecret` <sub>SecretStorage</sub>, `currentMode` <sub>MarkdownView</sub>, `getDoc` <sub>Editor</sub>, `isDesktop` <sub>Platform</sub>, `listSecrets` <sub>SecretStorage</sub>, `onRename` <sub>FileView</sub>, `addSearch` <sub>Setting/SettingGroup</sub>, `addSetting` <sub>SettingGroup</sub>, `addStatusBarItem` <sub>Plugin</sub>, `addTextArea` <sub>Setting</sub>, `components` <sub>Setting</sub>, `getAllFolders` <sub>Vault</sub>, `getAvailablePathForAttachment` <sub>FileManager</sub>, `getContainer` <sub>WorkspaceItem</sub>, `getControlValue` <sub>PluginSettingTab/SettingTab</sub>, `getDisplayText` <sub>FileView/View/WorkspaceLeaf</sub>, `getLastOpenFiles` <sub>Workspace</sub>, `handleLinkContextMenu` <sub>Workspace</sub>, `isIosApp` <sub>Platform</sub>, `isWin` <sub>Platform</sub>, `loadIfDeferred` <sub>WorkspaceLeaf</sub>, `minAppVersion` <sub>PluginManifest</sub>, `onChanged` <sub>AbstractTextComponent/MomentFormatComponent/SearchComponent</sub>, `onChooseItem` <sub>FuzzySuggestModal</sub>, `onChooseSuggestion` <sub>FuzzySuggestModal/SuggestModal</sub>, `onLoadFile` <sub>FileView/TextFileView</sub>, `popScope` <sub>Keymap</sub>, `promptForDeletion` <sub>FileManager</sub>, `pushScope` <sub>Keymap</sub>, `registerCliHandler` <sub>Plugin</sub>, `registerHoverLinkSource` <sub>Plugin</sub>, `registerObsidianProtocolHandler` <sub>Plugin</sub>, `requestSave` <sub>TextFileView</sub>, `requestSaveLayout` <sub>Workspace</sub>, `rootSplit` <sub>Workspace</sub>, `selectSuggestion` <sub>AbstractInputSuggest/PopoverSuggest/SuggestModal</sub>, `setControlValue` <sub>PluginSettingTab/SettingTab</sub>, `setDynamicTooltip` <sub>SliderComponent</sub>, `setLine` <sub>Editor</sub>
<!--/GEN:names:1-->

### 4.5 `app.*` members

Matched as `app.<sub>.<member>` and as `<anything>.<sub>.<member>` for `vault`, `workspace`, `metadataCache`,
`fileManager`, `internalPlugins`, `customCss`. "On a load path" has the tier 0 meaning above.

<!--GEN:app:counts-->
80 members in the public typings (27 on a load path) and 34 that are not (6 on a load path: `app.plugins.plugins`, `app.fileManager.createNewMarkdownFile`, `app.metadataTypeManager`, `app.commands.removeCommand`, `app.workspace.floatingSplit`, `app.workspace.registerHoverLinkSource`).
<!--/GEN:app:counts-->

**In the public typings**

<!--GEN:app:public-->
| Member | Plugins | Refs | Used by | On a load path |
|---|---|---|---|---|
| `app.vault.on` | 7 | 53 | Voice, Dataview, Templater, Calendar, Tasks, Kanban, Copilot | yes |
| `app.workspace.on` | 7 | 29 | Voice, Dataview, Templater, Calendar, Kanban, StyleSettings, Copilot | yes |
| `app.workspace.onLayoutReady` | 7 | 11 | Voice, Dataview, Templater, Tasks, Kanban, StyleSettings, Copilot | yes |
| `app.vault.getAbstractFileByPath` | 6 | 143 | Voice, Dataview, Templater, Calendar, Kanban, Copilot | yes |
| `app.metadataCache.getFileCache` | 6 | 47 | Dataview, Templater, Calendar, Tasks, Kanban, Copilot | yes |
| `app.metadataCache.getFirstLinkpathDest` | 6 | 45 | Dataview, Templater, Calendar, Tasks, Kanban, Copilot | yes |
| `app.workspace.getLeavesOfType` | 6 | 38 | Voice, Calendar, Tasks, Kanban, StyleSettings, Copilot | yes |
| `app.vault.cachedRead` | 6 | 25 | Voice, Dataview, Templater, Calendar, Tasks, Copilot |  |
| `app.workspace.trigger` | 6 | 16 | Dataview, Templater, Calendar, Kanban, StyleSettings, Copilot | yes |
| `app.workspace.getActiveFile` | 5 | 44 | Voice, Templater, Tasks, Kanban, Copilot | yes |
| `app.vault.read` | 5 | 32 | Voice, Dataview, Templater, Kanban, Copilot |  |
| `app.workspace.getActiveViewOfType` | 5 | 30 | Voice, Dataview, Templater, Kanban, Copilot | yes |
| `app.workspace.getLeaf` | 5 | 20 | Templater, Tasks, Kanban, StyleSettings, Copilot | yes |
| `app.vault.createFolder` | 5 | 6 | Voice, Templater, Calendar, Kanban, Copilot |  |
| `app.vault.adapter` | 4 | 75 | Dataview, Templater, Kanban, Copilot | yes |
| `app.vault.getMarkdownFiles` | 4 | 23 | Dataview, Templater, Tasks, Copilot |  |
| `app.vault.create` | 4 | 19 | Templater, Calendar, Tasks, Copilot |  |
| `app.vault.modify` | 4 | 16 | Voice, Templater, Kanban, Copilot | yes |
| `app.metadataCache.on` | 4 | 14 | Dataview, Tasks, Kanban, Copilot | yes |
| `app.vault.getRoot` | 4 | 6 | Voice, Templater, Kanban, Copilot |  |
| `app.fileManager.processFrontMatter` | 3 | 18 | Tasks, Kanban, Copilot | yes |
| `app.vault.createBinary` | 3 | 9 | Voice, Kanban, Copilot |  |
| `app.fileManager.renameFile` | 3 | 5 | Voice, Templater, Copilot |  |
| `app.vault.getResourcePath` | 3 | 5 | Voice, Dataview, Copilot |  |
| `app.workspace.openLinkText` | 3 | 5 | Dataview, Kanban, Copilot |  |
| `app.workspace.getRightLeaf` | 3 | 4 | Voice, Calendar, Copilot | yes |
| `app.vault.getFiles` | 2 | 11 | Voice, Copilot |  |
| `app.workspace.activeEditor` | 2 | 11 | Templater, Kanban |  |
| `app.workspace.revealLeaf` | 2 | 10 | Voice, Copilot | yes |
| `app.vault.adapter.read` | 2 | 9 | Dataview, Copilot |  |
| `app.vault.offref` | 2 | 8 | Tasks, Copilot |  |
| `app.vault.adapter.write` | 2 | 7 | Dataview, Copilot |  |
| `app.saveLocalStorage` | 2 | 6 | Tasks, Copilot | yes |
| `app.metadataCache.offref` | 2 | 5 | Tasks, Copilot |  |
| `app.workspace.getUnpinnedLeaf` | 2 | 5 | Dataview, Calendar |  |
| `app.workspace.offref` | 2 | 5 | Dataview, Copilot |  |
| `app.workspace.splitActiveLeaf` | 2 | 5 | Calendar, Kanban |  |
| `app.loadLocalStorage` | 2 | 4 | Tasks, Copilot | yes |
| `app.metadataCache.resolvedLinks` | 2 | 4 | Dataview, Copilot |  |
| `app.vault.getAllLoadedFiles` | 2 | 4 | Voice, Copilot |  |
| `app.vault.process` | 2 | 4 | Templater, Copilot |  |
| `app.workspace.layoutReady` | 2 | 4 | Dataview, Calendar | yes |
| `app.fileManager.getNewFileParent` | 2 | 3 | Templater, Kanban | yes |
| `app.fileManager.trashFile` | 2 | 3 | Voice, Copilot |  |
| `app.metadataCache.getCache` | 2 | 3 | Kanban, Copilot | yes |
| `app.vault.modifyBinary` | 2 | 3 | Voice, Copilot |  |
| `app.workspace.detachLeavesOfType` | 2 | 3 | StyleSettings, Copilot | yes |
| `app.workspace.setActiveLeaf` | 2 | 3 | Kanban, Copilot |  |
| `app.workspace.updateOptions` | 2 | 3 | Dataview, Templater | yes |
| `app.workspace.iterateAllLeaves` | 2 | 2 | Dataview, Copilot | yes |
| `app.vault.adapter.exists` | 1 | 19 | Copilot |  |
| `app.vault.off` | 1 | 16 | Copilot |  |
| `app.fileManager.generateMarkdownLink` | 1 | 5 | Kanban |  |
| `app.vault.getName` | 1 | 5 | Copilot |  |
| `app.vault.configDir` | 1 | 4 | Copilot | yes |
| `app.workspace.getMostRecentLeaf` | 1 | 4 | Copilot |  |
| `app.secretStorage` | 1 | 3 | Copilot |  |
| `app.metadataCache.fileToLinktext` | 1 | 3 | Copilot |  |
| `app.metadataCache.off` | 1 | 3 | Copilot |  |
| `app.metadataCache.trigger` | 1 | 3 | Dataview | yes |
| `app.vault.adapter.readBinary` | 1 | 3 | Copilot |  |
| `app.vault.rename` | 1 | 3 | Copilot |  |
| `app.keymap` | 1 | 2 | Copilot |  |
| `app.vault.adapter.getBasePath` | 1 | 2 | Templater |  |
| `app.vault.getFileByPath` | 1 | 2 | Tasks |  |
| `app.vault.readBinary` | 1 | 2 | Copilot |  |
| `app.scope` | 1 | 1 | Copilot |  |
| `app.fileManager.getAvailablePathForAttachment` | 1 | 1 | Copilot |  |
| `app.vault.adapter.list` | 1 | 1 | Copilot |  |
| `app.vault.adapter.mkdir` | 1 | 1 | Copilot |  |
| `app.vault.adapter.remove` | 1 | 1 | Copilot |  |
| `app.vault.adapter.rename` | 1 | 1 | Copilot |  |
| `app.vault.delete` | 1 | 1 | Templater |  |
| `app.vault.getAllFolders` | 1 | 1 | Templater |  |
| `app.workspace.activeEditor.file` | 1 | 1 | Templater |  |
| `app.workspace.activeLeaf` | 1 | 1 | Calendar |  |
| `app.workspace.containerEl` | 1 | 1 | Copilot |  |
| `app.workspace.getLastOpenFiles` | 1 | 1 | Copilot |  |
| `app.workspace.handleLinkContextMenu` | 1 | 1 | Kanban |  |
| `app.workspace.requestSaveLayout` | 1 | 1 | Kanban |  |
<!--/GEN:app:public-->

**Not in the public typings**

<!--GEN:app:internal-->
| Member | Plugins | Refs | Used by | On a load path |
|---|---|---|---|---|
| `app.plugins.plugins` | 3 | 11 | Kanban, StyleSettings, Copilot | yes |
| `app.internalPlugins.plugins` | 3 | 8 | Dataview, Calendar, Kanban |  |
| `app.vault.getConfig` | 3 | 8 | Templater, Calendar, Kanban |  |
| `app.internalPlugins.getPluginById` | 3 | 5 | Calendar, Kanban, Copilot |  |
| `app.plugins.getPlugin` | 2 | 10 | Calendar, Kanban |  |
| `app.foldManager` | 2 | 8 | Calendar, Kanban |  |
| `app.isMobile` | 2 | 6 | Dataview, Calendar |  |
| `app.dragManager` | 2 | 3 | Kanban, Copilot |  |
| `app.vault.adapter.basePath` | 2 | 2 | Templater, Kanban |  |
| `app.metadataCache.getBacklinksForFile` | 1 | 5 | Copilot |  |
| `app.plugins.enabledPlugins` | 1 | 5 | Kanban |  |
| `app.vault.getAvailablePathForAttachments` | 1 | 3 | Kanban |  |
| `app.mobileToolbar` | 1 | 2 | Kanban |  |
| `app.commands.executeCommandById` | 1 | 2 | Copilot |  |
| `app.fileManager.createNewMarkdownFile` | 1 | 2 | Kanban | yes |
| `app.setting.close` | 1 | 2 | Copilot |  |
| `app.appId` | 1 | 1 | Dataview |  |
| `app.metadataTypeManager` | 1 | 1 | Tasks | yes |
| `app.mobileNavbar` | 1 | 1 | Kanban |  |
| `app.openWithDefaultApp` | 1 | 1 | Templater |  |
| `app.commands.removeCommand` | 1 | 1 | StyleSettings | yes |
| `app.fileManager.promptForFileDeletion` | 1 | 1 | Calendar |  |
| `app.internalPlugins.getEnabledPluginById` | 1 | 1 | Templater |  |
| `app.metadataCache.isUserIgnored` | 1 | 1 | Copilot |  |
| `app.vault.adapter.fs` | 1 | 1 | Templater |  |
| `app.vault.config` | 1 | 1 | Kanban |  |
| `app.vault.exists` | 1 | 1 | Templater |  |
| `app.vault.getAbstractFileByPathInsensitive` | 1 | 1 | Templater |  |
| `app.vault.getAvailablePath` | 1 | 1 | Templater |  |
| `app.workspace.editorSuggest` | 1 | 1 | Kanban |  |
| `app.workspace.floatingSplit` | 1 | 1 | Kanban | yes |
| `app.workspace.handleExternalLinkContextMenu` | 1 | 1 | Kanban |  |
| `app.workspace.registerHoverLinkSource` | 1 | 1 | Kanban | yes |
| `app.workspace.unregisterHoverLinkSource` | 1 | 1 | Kanban |  |
<!--/GEN:app:internal-->

Core-plugin ids looked up under `app.internalPlugins.plugins`: <!--GEN:app:pluginids-->
`daily-notes` (Calendar, Kanban), `bookmarks` (Dataview), `templates` (Kanban)
<!--/GEN:app:pluginids-->

`app.vault.adapter.getBasePath` (Templater, Copilot) is typed, but only on `FileSystemAdapter`; both callers guard it
with `instanceof FileSystemAdapter` (verified: read the sites), so the web adapter does not need it.

Longer chains into internals: <!--GEN:app:chains-->
`internalPlugins.getPluginById` (Calendar, Kanban, Copilot), `plugins.getPlugin` (Calendar, Kanban), `vault.adapter.read` (Dataview, Copilot), `vault.adapter.write` (Dataview, Copilot), `app.foldManager.save` (Calendar, Kanban), `app.isMobile` (Dataview, Calendar), `app.saveLocalStorage` (Tasks, Copilot), `app.loadLocalStorage` (Tasks, Copilot), `plugins.plugins.dataview` (Kanban, Copilot), `app.foldManager.load` (Calendar, Kanban), `internalPlugins.plugins["daily-notes"]` (Calendar, Kanban), `vault.adapter.basePath` (Templater, Kanban), `vault.adapter.exists` (Copilot), `plugins.enabledPlugins.has` (Kanban), `app.secretStorage` (Copilot), `vault.adapter.readBinary` (Copilot), `app.dragManager.draggable` (Kanban), `app.mobileToolbar.update` (Kanban), `commands.executeCommandById` (Copilot), `internalPlugins.plugins` (Kanban), `internalPlugins.plugins["daily-notes"].instance` (Kanban), `plugins.plugins["nldates-obsidian"]` (Kanban), `plugins.plugins["settings-search"]` (StyleSettings), `setting.close` (Copilot), `vault.adapter.getBasePath` (Templater), `app.appId` (Dataview), `app.classList.add` (StyleSettings), `app.classList.contains` (StyleSettings), `app.classList.remove` (StyleSettings), `app.dragManager` (Copilot), `app.keymap.popScope` (Copilot), `app.keymap.pushScope` (Copilot), `app.metadataTypeManager` (Tasks), `app.mobileNavbar.containerEl.clientHeight` (Kanban), `app.openWithDefaultApp` (Templater), `app.scope` (Copilot), `commands.removeCommand` (StyleSettings), `internalPlugins.getEnabledPluginById` (Templater), `internalPlugins.plugins.bookmarks.instance` (Dataview), `internalPlugins.plugins.templates` (Kanban), `plugins.plugins.dataview.api` (Kanban), `plugins.plugins["obsidian-tasks-plugin"]` (Kanban), `plugins.plugins["templater-obsidian"]` (Kanban), `plugins.plugins["templater-obsidian"].settings` (Kanban), `vault.adapter.fs.uri` (Templater), `vault.adapter.list` (Copilot), `vault.adapter.mkdir` (Copilot), `vault.adapter.remove` (Copilot), `vault.adapter.rename` (Copilot), `workspace.activeEditor.file` (Templater), `workspace.editorSuggest.suggests.find` (Kanban)
<!--/GEN:app:chains-->

Literal arguments seen at those calls: <!--GEN:app:args-->
`plugins.getPlugin(periodic-notes)` (Calendar, Kanban), `internalPlugins.getPluginById(global-search)` (Kanban), `internalPlugins.getEnabledPluginById(daily-notes)` (Templater), `internalPlugins.getPluginById(daily-notes)` (Calendar), `plugins.getPlugin(calendar)` (Kanban), `vault.getConfig(defaultViewMode)` (Calendar), `vault.getConfig(newFileLocation)` (Templater), `vault.getConfig(openBehavior)` (Templater), `vault.getConfig(rightToLeft)` (Kanban), `vault.getConfig(smartIndentList)` (Kanban), `vault.getConfig(useMarkdownLinks)` (Kanban), `vault.getConfig(useTab)` (Kanban), `vault.getConfig(vimMode)` (Templater)
<!--/GEN:app:args-->

Shapes the callers rely on (verified where a site is cited in section 3, otherwise inferred from the call form):

| Member | Shape expected |
|---|---|
| `app.plugins.getPlugin(id)`, `app.plugins.plugins[id]` | The plugin instance or a falsy value; callers then read `.settings`, `.api`, `.loaded` |
| `app.plugins.enabledPlugins` | Has `.has(id)` |
| `app.internalPlugins.getPluginById(id)`, `app.internalPlugins.plugins[id]` | `{ enabled, instance }`; `instance.options` for `daily-notes`, `instance.items` for `bookmarks` |
| `app.internalPlugins.getEnabledPluginById(id)` | The instance itself (Templater reads `.options.folder`, `.options.format`) or a falsy value |
| `app.vault.getConfig(key)` | Value of a key of `.obsidian/app.json`; keys seen are listed above |
| `app.commands.executeCommandById(id)`, `.removeCommand(id)`, `.executeCommand(command)` | Methods on a real object; `executeCommand` is wrapped by Kanban |
| `app.setting.open()`, `.openTabById(id)`, `.close()` | Opens the settings modal on a plugin's tab |
| `app.foldManager.load(file)`, `.save(file, info)` | Calendar copies fold state from a template to a new note |
| `app.isMobile` | Boolean |
| `app.appId` | Stable string per vault |
| `app.dragManager.draggable` | `{ type: "file" \| "files" \| …, file, files }` or nothing, read on drop |

Receiver-agnostic probes for other well-known untyped names (name match only): <!--GEN:app:probes-->
`cm` (5: Dataview, Templater, Tasks, Kanban, Copilot), `getConfig` (4: Templater, Calendar, Kanban, Copilot), `_events` (3: Tasks, Kanban, Copilot), `basePath` (3: Templater, Kanban, Copilot), `getPluginById` (3: Calendar, Kanban, Copilot), `dragManager` (2: Kanban, Copilot), `foldManager` (2: Calendar, Kanban), `isAttached` (1: Copilot), `_loaded` (1: Kanban), `getBacklinksForFile` (1: Copilot), `setCollapsed` (1: StyleSettings), `appId` (1: Dataview), `executeCommandById` (1: Copilot), `getAvailablePathForAttachments` (1: Kanban), `mobileToolbar` (1: Kanban), `editMode` (1: Kanban), `fileCache` (1: Tasks), `editorSuggest` (1: Kanban), `embedRegistry` (1: Kanban), `floatingSplit` (1: Kanban), `getAvailablePath` (1: Templater), `getEnabledPluginById` (1: Templater), `getTags` (1: Copilot), `getTheme` (1: Copilot), `metadataTypeManager` (1: Tasks), `openTabById` (1: Copilot), `openWithDefaultApp` (1: Templater), `rebuildView` (1: Dataview), `setConfig` (1: StyleSettings), `setType` (1: Tasks), `unregisterView` (1: Kanban)
<!--/GEN:app:probes-->

### 4.6 Events

<!--GEN:events:on-->
| Subscription | Plugins | Used by | In typings |
|---|---|---|---|
| `vault.on("rename")` | 6 | Voice, Dataview, Templater, Tasks, Kanban, Copilot | yes |
| `vault.on("delete")` | 6 | Voice, Dataview, Templater, Calendar, Tasks, Copilot | yes |
| `vault.on("create")` | 5 | Voice, Templater, Calendar, Tasks, Copilot | yes |
| `vault.on("modify")` | 4 | Dataview, Calendar, Kanban, Copilot | yes |
| `metadataCache.on("changed")` | 3 | Tasks, Kanban, Copilot | yes |
| `workspace.on("active-leaf-change")` | 2 | Voice, Copilot | yes |
| `workspace.on("layout-change")` | 2 | Dataview, Copilot | yes |
| `metadataCache.on("resolved")` | 2 | Tasks, Copilot | yes |
| `workspace.on("file-menu")` | 2 | Templater, Kanban | yes |
| `workspace.on("dataview:refresh-views")` | 1 | Dataview | **no** |
| `metadataCache.on("dataview:api-ready")` | 1 | Kanban | **no** |
| `metadataCache.on("dataview:metadata-change")` | 1 | Kanban | **no** |
| `metadataCache.on("resolve")` | 1 | Dataview | yes |
| `workspace.on("css-change")` | 1 | StyleSettings | yes |
| `workspace.on("editor-menu")` | 1 | Copilot | yes |
| `workspace.on("file-open")` | 1 | Calendar | yes |
| `workspace.on("layout-ready")` | 1 | Calendar | **no** |
| `workspace.on("parse-style-settings")` | 1 | StyleSettings | **no** |
| `workspace.on("periodic-notes:settings-updated")` | 1 | Calendar | **no** |
| `workspace.on("settings-search-loaded")` | 1 | StyleSettings | **no** |
| `workspace.on("templater:all-templates-executed")` | 1 | Templater | **no** |
| `workspace.on("window-close")` | 1 | Kanban | yes |
| `workspace.on("window-open")` | 1 | Kanban | yes |
<!--/GEN:events:on-->

Subscriptions whose receiver the scanner could not name, filtered to event-like names: <!--GEN:events:unknown-->
`delete` (Copilot; typings: Vault), `rename` (Copilot; typings: Vault), `changed` (Copilot; typings: MetadataCache), `create` (Copilot; typings: Vault), `layout-change` (Copilot; typings: Workspace), `modify` (Copilot; typings: Vault), `visibility-change` (Kanban), `file-open` (Copilot; typings: Workspace), `obsidian-tasks-plugin:cache-update` (Tasks), `obsidian-tasks-plugin:reload-open-search-results` (Tasks), `obsidian-tasks-plugin:reload-vault` (Tasks), `obsidian-tasks-plugin:request-cache-update` (Tasks), `window-open` (Copilot; typings: Workspace)
<!--/GEN:events:unknown-->

Events the plugins trigger themselves on host objects (the host's `Events` must carry arbitrary names):
<!--GEN:events:trigger-->
`workspace:link-hover` (Dataview, Calendar), `workspace:file-menu` (Calendar, Copilot), `workspace:dataview:refresh-views` (Dataview), `workspace:templater:new-note-from-template` (Templater), `metadataCache:dataview:api-ready` (Dataview), `metadataCache:dataview:index-ready` (Dataview), `metadataCache:dataview:metadata-change` (Dataview), `workspace:css-change` (StyleSettings), `workspace:hover-link` (Kanban), `workspace:templater:all-templates-executed` (Templater), `workspace:templater:overwrite-file` (Templater), `workspace:templater:template-appended` (Templater)
<!--/GEN:events:trigger-->

### 4.7 Globals and helpers

Bare global identifiers, counted only where no enclosing scope declares the name (verified: counts for 30 watched
names equal the unresolved-reference counts of the AST oracle on all eight bundles). "In typings" refers to the
`declare global` block. `moment` is never referenced as a bare global; it is read as `window.moment` or as the
`obsidian` export.

<!--GEN:globals:bare-->
| Global | Plugins | Refs | Used by | In typings |
|---|---|---|---|---|
| `createFragment` | 6 | 27 | Dataview, Templater, Tasks, Kanban, StyleSettings, Copilot | yes |
| `createEl` | 5 | 21 | Voice, Templater, Tasks, StyleSettings, Copilot | yes |
| `createSpan` | 5 | 10 | Dataview, Templater, Tasks, Kanban, StyleSettings | yes |
| `activeDocument` | 4 | 23 | Voice, Templater, Kanban, Copilot | yes |
| `createDiv` | 4 | 8 | Dataview, Tasks, Kanban, Copilot | yes |
| `activeWindow` | 2 | 41 | Kanban, StyleSettings | yes |
| `app` | 1 | 33 | Kanban | **no** |
| `isBoolean` | 1 | 3 | Templater | yes |
<!--/GEN:globals:bare-->

`window.*` members of interest: <!--GEN:globals:window-->
`window.moment` (Dataview, Calendar, Tasks, Kanban), `window.app` (Dataview, Calendar, Kanban), `window.flatpickr` (Tasks, Kanban), `window.process` (Tasks, Copilot), `window.CodeMirror` (Dataview, Templater), `window.CodeMirrorAdapter` (Templater, Kanban), `window.Deno` (Copilot), `window.SettingsSearch` (StyleSettings), `window.trustedTypes` (Copilot), `window.require` (Templater), `window.DataviewAPI` (Kanban)
<!--/GEN:globals:window-->

`window.DataviewAPI`, `window.SettingsSearch` and `window.flatpickr` are set by plugins, not by the host. Node globals
probed (must stay undefined in the browser): <!--GEN:globals:node-->
`Buffer` (Voice, Dataview, Kanban, Copilot), `process` (Voice, Templater, Tasks, Kanban), `global` (Dataview)
<!--/GEN:globals:node-->

DOM and built-in prototype extensions, unambiguous names only:

<!--GEN:globals:proto-->
| Helper | Plugins | Refs | Used by |
|---|---|---|---|
| `createEl` | 8 | 204 | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot |
| `empty` | 8 | 79 | Voice, Dataview, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot |
| `createDiv` | 7 | 120 | Voice, Templater, Calendar, Tasks, Kanban, StyleSettings, Copilot |
| `addClass` | 7 | 84 | Voice, Dataview, Templater, Tasks, Kanban, StyleSettings, Copilot |
| `createSpan` | 7 | 77 | Voice, Dataview, Templater, Tasks, Kanban, StyleSettings, Copilot |
| `setText` | 6 | 45 | Voice, Templater, Tasks, Kanban, StyleSettings, Copilot |
| `removeClass` | 5 | 35 | Voice, Dataview, Tasks, Kanban, StyleSettings |
| `appendText` | 4 | 47 | Dataview, Tasks, Kanban, StyleSettings |
| `toggleClass` | 4 | 22 | Voice, Kanban, StyleSettings, Copilot |
| `addClasses` | 4 | 10 | Dataview, Tasks, Kanban, Copilot |
| `setCssProps` | 3 | 19 | Voice, Kanban, Copilot |
| `hasClass` | 3 | 13 | Voice, Kanban, Copilot |
| `isShown` | 3 | 10 | Dataview, Tasks, Copilot |
| `detach` | 3 | 9 | Calendar, Kanban, Copilot |
| `setAttr` | 3 | 9 | Templater, Kanban, Copilot |
| `getAttr` | 2 | 6 | Tasks, Kanban |
| `onNodeInserted` | 2 | 3 | Dataview, Kanban |
| `findAll` | 2 | 2 | Tasks, Kanban |
| `onClickEvent` | 2 | 2 | Kanban, StyleSettings |
| `onWindowMigrated` | 2 | 2 | Kanban, Copilot |
| `removeClasses` | 1 | 6 | StyleSettings |
| `toggleVisibility` | 1 | 3 | Kanban |
| `getText` | 1 | 2 | Kanban |
| `findAllSelf` | 1 | 1 | Dataview |
<!--/GEN:globals:proto-->

Names in the typings' extensions that also exist natively or are too common to attribute (implement them, but the
counts mean little): <!--GEN:globals:protoAmbiguous-->
`indexOf` (8), `startsWith` (8), `format` (8), `on` (8), `find` (7), `endsWith` (7), `remove` (7), `contains` (7), `trigger` (7), `first` (5), `hide` (5), `doc` (4), `last` (4), `innerHeight` (4), `show` (4), `instanceOf` (4), `off` (3), `innerWidth` (3), `toggle` (3), `win` (2), `unique` (2), `insertAfter` (1), `targetNode` (1), `findLastIndex` (1)
<!--/GEN:globals:protoAmbiguous-->

Icon ids passed to `setIcon`, `addRibbonIcon`, `getIcon` or an `icon:` property: <!--GEN:icons-->
`pencil`, `lucide-x`, `lucide-copy`, `lucide-rotate-ccw`, `reset`, `lucide-archive`, `arrow-down-up`, `play`, `refresh-ccw`, `info`, `lucide-server`, `lucide-settings`, `lucide-square-kanban`, `lucide-table`, `lucide-trash-2`, `lucide-trello`, `play-circle`, `settings`, `arrow-left-to-line`, `arrow-right-to-line`, `audio-lines`, `book-open`, `eye`, `folder`, `install`, `lucide-arrow-down`, `lucide-arrow-up`, `lucide-calendar-check`, `lucide-clock`, `lucide-edit`, `lucide-edit-3`, `lucide-file-plus-2`, `lucide-file-text`, `lucide-link`, `lucide-list-end`, `lucide-list-start`, `lucide-pencil`, `lucide-plus-circle`, `lucide-wrap-text`, `message-square`, `pause`, `trash`, `trash-2`, `calendar-with-checkmark`, `case-sensitive`, `check-in-circle`, `clipboard-list`, `code`, `download`, `fast-forward`, `file-diff`, `folder-open`, `folder-plus`, `gear`, `lucide-check`, `lucide-filter`, `minus`, `more-vertical`, `paperclip`, `pause-circle`, `plus`, `rewind`, `right-triangle`, `search`, `skip-back`, `skip-forward`, `text-cursor`, `unlink`
<!--/GEN:icons-->

Both bare Lucide ids and `lucide-`-prefixed ids occur, and so do pre-Lucide Obsidian ids (`calendar-with-checkmark`,
`right-triangle`, `check-in-circle`, `reset`, `trash`, `gear`, `install`).

### 4.8 Browser APIs that need a host decision

<!--GEN:browser-->
| API | Plugins | Refs | Used by |
|---|---|---|---|
| requestAnimationFrame | 6 | 63 | Voice, Dataview, Tasks, Kanban, StyleSettings, Copilot |
| navigator.userAgent | 5 | 44 | Voice, Dataview, Tasks, Kanban, Copilot |
| FileReader | 5 | 13 | Voice, Dataview, Kanban, StyleSettings, Copilot |
| new Function() | 5 | 9 | Dataview, Templater, Tasks, Kanban, Copilot |
| process.* (Node global) | 4 | 307 | Voice, Tasks, Kanban, Copilot |
| Buffer (Node global) | 4 | 59 | Voice, Dataview, Kanban, Copilot |
| Blob | 4 | 41 | Voice, Dataview, Templater, Copilot |
| getComputedStyle | 4 | 36 | Tasks, Kanban, StyleSettings, Copilot |
| localStorage | 4 | 24 | Dataview, Calendar, Kanban, StyleSettings |
| navigator.clipboard | 4 | 14 | Templater, Tasks, Kanban, Copilot |
| fetch() | 4 | 10 | Voice, Dataview, Templater, Copilot |
| URL.createObjectURL | 4 | 6 | Voice, Dataview, Templater, Copilot |
| navigator.language(s) | 4 | 5 | Dataview, Calendar, Tasks, Copilot |
| TextDecoder/TextEncoder | 3 | 66 | Voice, Templater, Copilot |
| ResizeObserver | 3 | 20 | Tasks, Kanban, Copilot |
| performance.now | 3 | 19 | Voice, Kanban, Copilot |
| MutationObserver | 3 | 14 | Dataview, Tasks, Copilot |
| window.open | 3 | 13 | Tasks, Kanban, Copilot |
| IntersectionObserver | 3 | 11 | Tasks, Kanban, Copilot |
| document.styleSheets | 3 | 5 | Tasks, Kanban, StyleSettings |
| ReadableStream | 2 | 45 | Voice, Copilot |
| AbortController | 2 | 42 | Voice, Copilot |
| structuredClone | 2 | 27 | Voice, Copilot |
| crypto.randomUUID | 2 | 12 | Voice, Copilot |
| crypto.subtle | 2 | 10 | Voice, Copilot |
| crypto.getRandomValues | 2 | 6 | Voice, Copilot |
| DOMParser | 2 | 5 | Kanban, Copilot |
| navigator.platform | 2 | 5 | Dataview, Copilot |
| MessageChannel | 2 | 4 | Dataview, Copilot |
| matchMedia | 2 | 4 | Kanban, Copilot |
| XMLHttpRequest | 2 | 2 | Dataview, Copilot |
| document.execCommand | 2 | 2 | StyleSettings, Copilot |
| global.* (Node global) | 1 | 11 | Dataview |
| WebAssembly | 1 | 5 | Templater |
| indexedDB | 1 | 3 | Dataview |
| AudioContext | 1 | 2 | Copilot |
| __dirname / __filename | 1 | 2 | Copilot |
| eval() | 1 | 2 | Dataview |
| window.fetch / globalThis.fetch | 1 | 2 | Copilot |
| window.require / globalThis.require | 1 | 2 | Templater |
| CompressionStream | 1 | 1 | Copilot |
| Worker | 1 | 1 | Dataview |
| attachShadow (Shadow DOM) | 1 | 1 | Tasks |
| new Audio() / HTMLAudioElement | 1 | 1 | Voice |
<!--/GEN:browser-->

Decisions this forces:

- **HTTP.** Voice and Copilot use `requestUrl` (10 and 20 sites) and expect no CORS limits; route it through the server
  proxy. Plain `fetch` also occurs in four plugins (Voice, Dataview, Templater, Copilot) and stays subject to CORS.
- **`localStorage` and `indexedDB`.** Dataview caches in IndexedDB under `dataview/cache/<appId>`; storage is per origin,
  so two vaults on one origin need distinct `appId`s. `app.loadLocalStorage` / `saveLocalStorage` are used by Copilot,
  Templater and Tasks.
- **`new Function` / `eval`.** Dataview (DataviewJS), Templater, Tasks, Kanban and Copilot need them; a Content Security
  Policy without `unsafe-eval` breaks these plugins.
- **`document.styleSheets`.** See step 6 at the top.
- **Workers and WebAssembly.** Dataview constructs one `Worker` from source embedded in the bundle as base64
  (verified: read the factory; that the URL is a `blob:` URL is inferred from the helper's name). Templater
  instantiates WebAssembly, by streaming when handed a `Response` and from bytes otherwise (verified: read the site;
  that the bytes are embedded is inferred). CSP must allow `blob:` workers and `wasm-unsafe-eval`.
- **Clipboard.** `navigator.clipboard` (Templater, Tasks, Kanban, Copilot) needs a secure context, which
  `tailscale serve` HTTPS provides.

### 4.9 CodeMirror members

<!--GEN:codemirror-->
`@codemirror/commands → insertBlankLine` (Kanban), `@codemirror/language → StreamLanguage` (Templater), `@codemirror/language → syntaxTree` (Dataview), `@codemirror/language → tokenClassNodeProp` (Dataview), `@codemirror/state → EditorSelection` (Kanban, Copilot), `@codemirror/state → Prec` (Templater, Kanban), `@codemirror/state → RangeSetBuilder` (Dataview), `@codemirror/state → RangeValue` (Dataview), `@codemirror/state → StateEffect` (Dataview, Copilot), `@codemirror/state → StateField` (Dataview, Kanban, Copilot), `@codemirror/view → BlockType` (Copilot), `@codemirror/view → Decoration` (Dataview, Kanban, Copilot), `@codemirror/view → EditorView` (Kanban, Copilot), `@codemirror/view → MatchDecorator` (Kanban), `@codemirror/view → ViewPlugin` (Dataview, Tasks, Kanban, Copilot), `@codemirror/view → WidgetType` (Dataview, Kanban), `@codemirror/view → keymap` (Kanban), `@codemirror/view → placeholder` (Kanban)
<!--/GEN:codemirror-->

These must come from the same package instances as the host editor. `editorInfoField`, `editorLivePreviewField` and
`livePreviewState` are `obsidian` exports and appear in section 4.2.

### 4.10 CSS

**Host variables read**, by number of consumers out of nine (eight plugins and Minimal; plugin scripts count too).
<!--GEN:css:vars:counts-->
146 host-defined variables are read by at least one plugin stylesheet, plugin script or the theme.
<!--/GEN:css:vars:counts-->

- **9:** <!--GEN:css:vars:9-->
–
<!--/GEN:css:vars:9-->
- **8:** <!--GEN:css:vars:8-->
–
<!--/GEN:css:vars:8-->
- **7:** <!--GEN:css:vars:7-->
`--background-modifier-border`, `--interactive-accent`, `--text-normal`
<!--/GEN:css:vars:7-->
- **6:** <!--GEN:css:vars:6-->
`--background-secondary`, `--text-muted`
<!--/GEN:css:vars:6-->
- **5:** <!--GEN:css:vars:5-->
`--background-secondary-alt`, `--font-monospace`, `--interactive-accent-hover`, `--radius-s`, `--text-accent`, `--text-error`, `--text-faint`, `--text-on-accent`
<!--/GEN:css:vars:5-->
- **4:** <!--GEN:css:vars:4-->
`--background-modifier-error-rgb`, `--background-modifier-hover`, `--background-primary`, `--background-primary-alt`, `--font-ui-small`, `--line-height-tight`, `--radius-m`, `--size-2-2`, `--size-4-1`, `--size-4-2`
<!--/GEN:css:vars:4-->
- **3:** <!--GEN:css:vars:3-->
`--background-modifier-border-focus`, `--code-normal`, `--font-ui-smaller`, `--interactive-hover`, `--shadow-s`, `--size-4-4`, `--size-4-6`, `--size-4-8`, `--table-border-color`, `--text-selection`
<!--/GEN:css:vars:3-->
- **2:** <!--GEN:css:vars:2-->
`--background-modifier-active-hover`, `--background-modifier-box-shadow`, `--background-modifier-error`, `--background-modifier-error-hover`, `--checkbox-size`, `--color-green`, `--color-orange`, `--color-red`, `--color-yellow`, `--cursor`, `--font-interface`, `--font-semibold`, `--font-smallest`, `--font-text-size`, `--font-ui-medium`, `--input-radius`, `--interactive-accent-hsl`, `--layer-popover`, `--mono-rgb-100`, `--safe-area-inset-bottom`, `--size-2-1`, `--size-4-12`, `--size-4-3`, `--size-4-5`, `--table-border-width`, `--text-accent-hover`
<!--/GEN:css:vars:2-->
- **1:** <!--GEN:css:vars:1-->
`--background-modifier-border-hover`, `--background-modifier-message`, `--background-modifier-success`, `--bases-table-header-icon-display`, `--bold-weight`, `--border-width`, `--callout-color`, `--callout-warning`, `--code-background`, `--code-border-color`, `--code-border-width`, `--code-comment`, `--code-function`, `--code-keyword`, `--code-operator`, `--code-property`, `--code-radius`, `--code-size`, `--code-string`, `--code-tag`, `--code-value`, `--color-blue`, `--color-cyan`, `--color-cyan-rgb`, `--color-green-rgb`, `--color-pink`, `--color-pink-rgb`, `--color-purple-rgb`, `--color-red-rgb`, `--color-yellow-rgb`, `--cursor-link`, `--divider-color-hover`, `--dropdown-background`, `--file-line-width`, `--file-margins`, `--font-bold`, `--font-medium`, `--font-normal`, `--font-small`, `--font-smaller`, `--font-text`, `--font-text-override`, `--font-ui-large`, `--frame-left-space`, `--icon-s`, `--icon-xs`, `--input-height`, `--input-shadow`, `--interactive-normal`, `--italic-color`, `--keyboard-height`, `--layer-menu`, `--layer-modal`, `--layer-tooltip`, `--line-height-normal`, `--link-color`, `--menu-shadow`, `--modal-background`, `--modal-height`, `--modal-max-height`, `--modal-max-width`, `--modal-width`, `--nav-item-color-selected`, `--p-spacing`, `--radius-l`, `--radius-xl`, `--size-2-3`, `--size-4-16`, `--table-drag-handle-size`, `--table-header-background`, `--table-header-weight`, `--table-row-background-hover`, `--table-selection-border-color`, `--tag-background`, `--tag-color`, `--tag-padding-x`, `--tag-padding-y`, `--text-success`, `--text-warning`, `--toggle-radius`, `--toggle-s-border-width`, `--toggle-s-thumb-height`, `--toggle-s-thumb-width`, `--toggle-s-width`, `--toggle-thumb-color`, `--toggle-thumb-radius`, `--view-bottom-spacing`
<!--/GEN:css:vars:1-->

Variables read that neither the host stylesheet nor the reader defines (set from script, by another plugin, or stale):
<!--GEN:css:vars:unresolved-->
`--mobile-navbar-height` (Voice, Kanban), `--blockquote-size` (Minimal), `--gutter-background` (Minimal), `--radius-xs` (Voice), `--background-modifier-active` (Voice), `--bases-toolbar-opacity` (Minimal), `--border-color` (Minimal), `--checkbox-icon` (Minimal), `--editor-font-size` (Minimal), `--font-editor-override` (Minimal), `--font-ui-larger` (Copilot), `--h2` (Minimal), `--interactive-success` (StyleSettings), `--nav-item-background` (Voice), `--tab-stacked-spine-order` (Minimal), `--text-muted-rgb` (Kanban)
<!--/GEN:css:vars:unresolved-->

**Host classes plugins depend on** (in a plugin stylesheet selector or in a string literal of its script), two or more
plugins: <!--GEN:css:plugin:hostclasses2-->
`is-mobile` (5), `modal-content` (5), `clickable-icon` (4), `mod-cta` (4), `task-list-item-checkbox` (4), `theme-dark` (4), `internal-link` (3), `mod-warning` (3), `modal` (3), `modal-button-container` (3), `selected` (3), `setting-item-description` (3), `theme-light` (3), `view-content` (3), `cm-comment` (2), `disabled` (2), `external-link` (2), `hidden` (2), `is-active` (2), `is-disabled` (2), `is-hidden` (2), `is-loading` (2), `is-unresolved` (2), `markdown-preview-view` (2), `markdown-rendered` (2), `mod-secondary` (2), `modal-close-button` (2), `modal-title` (2), `setting-item` (2), `setting-item-control` (2), `slider` (2), `tag` (2), `task-list-item` (2), `workspace-leaf-content` (2)
<!--/GEN:css:plugin:hostclasses2-->

One plugin: <!--GEN:css:plugin:hostclasses1-->
`active`, `callout-content`, `checkbox-container`, `cm-attribute`, `cm-builtin`, `cm-def`, `cm-editor`, `cm-em`, `cm-error`, `cm-highlight`, `cm-hr`, `cm-keyword`, `cm-link`, `cm-meta`, `cm-number`, `cm-operator`, `cm-property`, `cm-qualifier`, `cm-s-obsidian`, `cm-scroller`, `cm-sizer`, `cm-strikethrough`, `cm-string`, `cm-string-2`, `cm-strong`, `cm-table-widget`, `cm-tag`, `cm-type`, `cm-underline`, `cm-variable`, `cm-variable-2`, `cm-variable-3`, `collapse-indicator`, `copy-code-button`, `footnote-backref`, `footnote-link`, `footnote-ref`, `form-field`, `form-field-help`, `heading-collapse-indicator`, `inline-block`, `internal-embed`, `is-collapsed`, `is-complete`, `is-dragging`, `is-enabled`, `is-focused`, `is-highlighted`, `is-invalid`, `is-selected`, `list-item`, `lucide-check`, `lucide-chevrons-up-down`, `lucide-clock`, `lucide-more-vertical`, `markdown-embed`, `markdown-embed-link`, `markdown-source-view`, `message`, `metadata-container`, `mobile-toolbar`, `mod-cm6`, `mod-empty-state`, `mod-error`, `mod-lg`, `mod-list`, `mod-raised`, `modal-container`, `modal-header`, `modal-header-button`, `notice-button-container`, `notice-cta`, `pdf-container`, `pdf-viewer-container`, `prompt-input`, `right-triangle`, `rtl`, `setting-item-heading`, `setting-item-info`, `setting-item-name`, `suggestion-container`, `suggestion-content`, `svg-icon`, `table-cell-wrapper`, `table-wrapper`, `textLayer`, `tooltip`, `u-pop`, `view-header`, `workspace-drawer`, `workspace-tab-container`
<!--/GEN:css:plugin:hostclasses1-->

Classes plugin stylesheets attach to `body`/`html`/`:root`: <!--GEN:css:root-->
`is-mobile` (Copilot, Minimal), `native-scrollbars` (Kanban)
<!--/GEN:css:root-->

Body classes set from plugin script: <!--GEN:css:bodyops-->
`add:block-interactivity-` (Copilot), `add:css-settings-manager` (StyleSettings), `hasClass:theme-dark` (Copilot), `remove:block-interactivity-` (Copilot), `remove:css-settings-manager` (StyleSettings)
<!--/GEN:css:bodyops-->

`data-*`, `aria-*` and direction attributes in plugin and theme selectors: <!--GEN:css:attrs-->
`data-type` (Kanban, Copilot, Minimal), `data-level` (StyleSettings, Minimal), `data-task` (Minimal), `data-theme` (StyleSettings), `data-state` (Copilot), `contenteditable` (Copilot), `dir` (Kanban), `data-view-type` (Minimal), `data-side` (Copilot), `data-axis` (Kanban), `data-disabled` (Copilot), `data-highlighted` (Copilot), `data-id` (Minimal), `data-menu-open` (Copilot), `data-quick-ask-selectable` (Copilot), `data-change` (Copilot), `data-deletable` (Kanban), `data-value` (Kanban)
<!--/GEN:css:attrs-->

Minimal's variable and class lists are in appendix A.

## 5. Everything used that is not in the public typings

1. **`obsidian` module exports: none.** Every one of the 55 exports referenced is a runtime export of the 1.16.0
   typings (verified: scanner and AST oracle agree on all eight bundles).
2. **`app.*` members:** the second table of section 4.5, and the shapes below it.
3. **Instance-level internals** (hand-checked): `Editor#cm`, the CodeMirror `EditorView` behind an `Editor`, is
   read by Dataview (dispatches an effect to every Markdown view on layout change), Tasks (reads `editorInfoField`
   from its state, dispatches a key event on its `contentDOM`), Copilot (state, `dom`, `contentDOM`) and Templater
   (`editor.cm.cm` for the Vim adapter when the `vimMode` config is on, inside a `try`). Kanban reads
   `Component#_loaded` on its plugin, `WorkspaceLeaf#id`, and `EditorSuggest#suggestEl` / `#updatePosition`
   (section 4.3). The scanner finds these only by name or through `this`; members read on other host objects in
   minified code can be missing from this list.
4. **Mobile-only internals** implied by the platform profile: section 2.
5. **Events.** One untyped host event is subscribed to: `layout-ready` on the workspace (Calendar). One untyped event is
   triggered for the host to act on: `hover-link` on the workspace (Kanban); Obsidian 1.15.1 handles it (verified: 15
   occurrences in `app.js`). Dataview and Calendar trigger `link-hover`, which 1.15.1 never mentions (verified: zero
   occurrences), so nothing needs to listen. All other rows marked **no** in section 4.6 are plugin-to-plugin events
   (`dataview:*`, `templater:*`, `periodic-notes:settings-updated`, `parse-style-settings`, `settings-search-loaded`).
6. **Globals:** `app` (bare in Kanban; `window.app` in Calendar, Dataview and Kanban), `moment` (as
   `window.moment`), `window.CodeMirror` and `window.CodeMirrorAdapter` (probed by Dataview, Templater and Kanban
   for the legacy editor and Vim mode; absence is handled, inferred).
7. **Vault config keys** read through `vault.getConfig`: `defaultViewMode`, `newFileLocation`, `openBehavior`,
   `vimMode`, `smartIndentList`, `useMarkdownLinks`, `useTab`, `rightToLeft`, `userIgnoreFilters`.
8. **Host method wrapping:** Kanban's four patched methods, section 3.6.
9. **Icon ids** outside the Lucide set: section 4.7.

## 6. The scanner

### 6.1 Usage

```
node tools/compat/scan-plugin-api.mjs [--out dir] [--dts file] [--host-css file] [--samples] <plugin-or-theme-dir>...
```

A directory with `manifest.json` and `main.js` is a plugin; one with `theme.css` is a theme. Output is `<id>.json` per
input and `merged.json`, by default in `.research/plugins/_scan/`. `--host-css` splits class and variable names into
host-defined and other; `--samples` adds short source contexts and must stay out of the repository. No dependencies;
the nine inputs scan in about two seconds.

### 6.2 What it extracts

| Brief item | Output keys |
|---|---|
| (a) required modules, guarded or not | `requires[module]`: `kind`, `count`, `eager`, `deferred`, `inTry`, `guardHint`, `via`, `verdict` |
| (b) members of the `obsidian` module | `obsidianMembers[name]`: `count`, `extends`, `new`, `instanceof`, `call`, `eager`, `onload`, `statics`, `inTypings`; also `obsidianMembersNotInTypings`, `obsidianStatics`, `otherModuleMembers` |
| (c) `app` chains | `appMembers[sub][member]` with `public`, `appChains`, `internalNameProbes` |
| (d) globals and browser APIs | `globals`, `windowMembers`, `protoHelpers`, `browserApis`, `requestApis`, `bodyClassOps` |
| (e) CSS | `css.*` per stylesheet, `jsCss.*` for names inside script strings |
| extra | `events`, `literalArgs`, `commands`, `viewTypes`, `icons`, `pluginClasses`, `subclassThisMembers`, `tier0Static`, `apiMemberNames` |

### 6.3 Method

1. A hand-written lexer masks comments, string bodies, template text and regex literals, and records every function
   scope with the names it declares.
2. Module aliases (`x = require("m")`, `x = wrap(require("m"))`, interop re-wraps, destructuring) are resolved to the
   scope that declares the name. A use is dropped when an enclosing function redeclares that name.
3. `require` sites are classified by position: top level, inside a lazy-init wrapper (`name = wrap(() => {…})`) that
   is reachable from top level through zero-argument calls, or inside any other function. Helpers of the form
   `function need(x) { … require(x) }` are followed for Node and host module names.
4. Candidate global names are counted only where neither an enclosing function nor the bundle's top level declares
   them; object keys and member definitions are skipped.
5. Everything else is pattern matching on the masked code, with string arguments read back from the source.

### 6.4 Validation

- **Lexer health.** Brace, bracket and template nesting returns to zero at end of file for all eight bundles, including
  the 5.5 MB Copilot bundle (verified: `lexer.health` is all zeros in every scan).
- **AST oracle.** An acorn + eslint-scope script in `.research/plugins/_tools/` resolves aliases with real scope
  analysis. Member names, counts and `extends` / `new` / `instanceof` counts for **every required module** agree
  exactly on all eight bundles: 16, 22, 36, 12, 31, 37, 11 and 114 members respectively (verified: zero member diffs).
  The scanner reports more `require` sites than the oracle because it also follows `import()`, `x.require()` and the
  helper form.
- **Globals.** The oracle's unresolved references match the scanner's global counts for all 30 watched names on all
  eight bundles (verified: zero diffs).
- **By hand, on a minified bundle (Style Settings).** An unscoped search for each of its 17 aliases gives the same 11
  members with the same counts, the same 17 `require("obsidian")` sites and the same seven `extends` clauses (verified).
- **Spot reads.** Every claim in sections 1.2, 2 and 3 marked "read the site" was checked against the bundle text.

### 6.5 Known blind spots

- **Tier 0 is static.** Nothing was executed (the dynamic trace was blocked, section 0), so "on a load path" misses
  code reached through other objects and counts code inside callbacks that run later. Treat it as a lower bound and
  confirm with the headless acceptance run.
- **Instance members of host objects** are seen only through `this` in a direct subclass or by a name probe. A read
  such as `leaf.id` on a minified variable is invisible.
- **Eagerness is a reachability estimate** over wrapper names; a wrapper invoked through a non-trivial expression is
  classed as deferred.
- **Receivers are lost in minified code.** `e.getConfig("x")` is only seen when written as `….vault.getConfig`.
  Section 4.4 and the probe list compensate by name, without a receiver.
- **`app.plugins`, `app.commands`, `app.setting`** are matched behind a literal `app.` or when followed by a known
  internal member name; other uses are missed.
- **`.app.` on a non-Obsidian object** is counted (one false hit was seen and removed by hand: a colour-picker library
  in Style Settings).
- **Constants.** Values marked `~` come from the first module-level `name = "literal"`; minified names can collide.
  Non-literal ids (Copilot's commands) are reported only as a count.
- **Regex-versus-division** after `)` is read as division; a method named `if`, `for`, `while`, `switch` or `with` is
  read as a control block. Neither occurred in a way that unbalanced a bundle.
- **CSS.** Class and variable names only; no cascade, no specificity, and nested at-rules are flattened. Class names
  inside script strings are matched against the host stylesheet's class list, so a plugin-own class that shares a host
  name is counted.
- **Host stylesheet comparison** uses Obsidian 1.15.1's `app.css`; names added in 1.16 are reported as unresolved.

## 7. Evidence

All under `.research/` (git-ignored):

- `plugins/<id>/` — release files; `.release-tag` records the tag. `plugins/_alt/` — Calendar beta, Dataview 0.5.70,
  Voice 1.22.1.
- `themes/Minimal/` — `manifest.json`, `theme.css`.
- `plugins/_scan/<id>.json`, `plugins/_scan/merged.json` — scanner output, with contexts.
- `plugins/_tools/` — `run-scan.sh`, `oracle-ast.mjs`, `compare-oracle.mjs`, `ctx.mjs`, `gen-doc.mjs`.
  `trace-load.mjs` is an **unexecuted** draft of a dynamic load tracer: the attempt to run it was blocked by the
  session's permission classifier and it was not run another way. `_scan/_oracle-globals-<id>.json` holds the
  oracle's unresolved references.

## Appendix A. Minimal theme

### A.1 Host variables Minimal overrides

<!--GEN:css:minimal:override-->
`--accent-h`, `--accent-l`, `--accent-s`, `--background-modifier-active-hover`, `--background-modifier-border`, `--background-modifier-border-focus`, `--background-modifier-border-hover`, `--background-modifier-box-shadow`, `--background-modifier-cover`, `--background-modifier-form-field`, `--background-modifier-hover`, `--background-modifier-success`, `--background-primary`, `--background-primary-alt`, `--background-secondary`, `--background-secondary-alt`, `--bases-embed-border-radius`, `--bases-embed-border-width`, `--bases-embed-transform`, `--bases-embed-width`, `--bases-header-border-width`, `--bases-header-padding-end`, `--bases-header-padding-start`, `--bases-table-column-border-width`, `--bases-table-font-size`, `--bases-table-group-background`, `--bases-table-row-border-width`, `--blockquote-border-color`, `--blockquote-border-thickness`, `--blockquote-color`, `--border-width`, `--callout-blend-mode`, `--callout-border-opacity`, `--callout-border-width`, `--callout-title-size`, `--canvas-dot-pattern`, `--checkbox-color`, `--checkbox-marker-color`, `--checkbox-radius`, `--checkbox-size`, `--checklist-done-color`, `--checklist-done-decoration`, `--code-background`, `--code-normal`, `--code-white-space`, `--collapse-icon-color`, `--color-blue`, `--color-blue-rgb`, `--color-cyan`, `--color-cyan-rgb`, `--color-green`, `--color-green-rgb`, `--color-orange`, `--color-orange-rgb`, `--color-pink`, `--color-pink-rgb`, `--color-purple`, `--color-purple-rgb`, `--color-red`, `--color-red-rgb`, `--color-yellow`, `--color-yellow-rgb`, `--divider-color`, `--divider-width`, `--embed-background`, `--embed-block-shadow-hover`, `--embed-border-start`, `--embed-max-height`, `--embed-padding`, `--file-margins`, `--file-margins-y`, `--font-bold`, `--font-ui-medium`, `--font-ui-smaller`, `--h1-color`, `--h1-size`, `--h1-style`, `--h1-variant`, `--h1-weight`, `--h2-color`, `--h2-size`, `--h2-style`, `--h2-variant`, `--h2-weight`, `--h3-color`, `--h3-size`, `--h3-style`, `--h3-variant`, `--h3-weight`, `--h4-color`, `--h4-size`, `--h4-style`, `--h4-variant`, `--h4-weight`, `--h5-color`, `--h5-size`, `--h5-style`, `--h5-variant`, `--h5-weight`, `--h6-color`, `--h6-size`, `--h6-style`, `--h6-variant`, `--h6-weight`, `--header-height`, `--heading-spacing`, `--icon-color`, `--icon-color-active`, `--icon-color-focus`, `--icon-color-focused`, `--icon-color-hover`, `--icon-opacity`, `--image-radius`, `--indentation-guide-color`, `--indentation-guide-color-active`, `--indentation-guide-width-active`, `--inline-title-margin-bottom`, `--input-height`, `--input-shadow`, `--interactive-accent`, `--interactive-accent-hover`, `--interactive-hover`, `--interactive-normal`, `--line-height-normal`, `--link-color`, `--link-decoration`, `--link-external-decoration`, `--link-unresolved-decoration-color`, `--link-unresolved-decoration-style`, `--link-unresolved-opacity`, `--list-indent`, `--list-marker-color`, `--list-spacing`, `--metadata-divider-width`, `--metadata-gap`, `--metadata-input-background-active`, `--metadata-input-font-size`, `--metadata-label-background-active`, `--metadata-label-font-size`, `--metadata-label-width`, `--mobile-sidebar-background`, `--modal-border-color`, `--modal-border-width`, `--nav-collapse-icon-color`, `--nav-collapse-icon-color-collapsed`, `--nav-indentation-guide-color`, `--nav-item-background-active`, `--nav-item-background-hover`, `--nav-item-color`, `--nav-item-color-active`, `--nav-item-color-hover`, `--nav-item-color-selected`, `--nav-item-white-space`, `--p-spacing`, `--pdf-shadow`, `--pdf-thumbnail-shadow`, `--prompt-border-color`, `--prompt-border-width`, `--raised-background`, `--raised-mask-border-width`, `--raised-shadow`, `--ribbon-background`, `--ribbon-background-collapsed`, `--ribbon-width`, `--scrollbar-active-thumb-bg`, `--scrollbar-bg`, `--scrollbar-thumb-bg`, `--search-result-background`, `--setting-items-background`, `--setting-items-border-width`, `--sidebar-tab-container-background`, `--sidebar-tab-text-display`, `--status-bar-background`, `--status-bar-border-color`, `--status-bar-border-width`, `--status-bar-position`, `--status-bar-radius`, `--tab-background`, `--tab-background-active`, `--tab-container-background`, `--tab-curve`, `--tab-divider-color`, `--tab-outline-color`, `--tab-outline-width`, `--tab-radius`, `--tab-radius-active`, `--tab-stacked-text-align`, `--tab-stacked-text-transform`, `--tab-text-color`, `--tab-text-color-active`, `--tab-text-color-focused`, `--tab-text-color-focused-active`, `--tab-text-color-focused-active-current`, `--table-add-button-border-width`, `--table-border-width`, `--table-column-alt-background`, `--table-column-first-border-width`, `--table-column-last-border-width`, `--table-drag-handle-background-active`, `--table-drag-handle-color-active`, `--table-header-border-width`, `--table-header-size`, `--table-row-alt-background`, `--table-row-alt-background-hover`, `--table-row-background-hover`, `--table-row-last-border-width`, `--table-selection`, `--table-selection-border-color`, `--table-selection-border-radius`, `--table-selection-border-width`, `--table-text-size`, `--table-white-space`, `--tag-background`, `--tag-background-hover`, `--tag-border-color`, `--tag-border-color-hover`, `--tag-border-width`, `--tag-color`, `--tag-color-hover`, `--tag-padding-x`, `--tag-padding-y`, `--tag-size`, `--text-accent`, `--text-accent-hover`, `--text-error`, `--text-faint`, `--text-muted`, `--text-normal`, `--text-on-accent`, `--text-on-accent-inverted`, `--text-selection`, `--titlebar-background`, `--titlebar-background-focused`, `--titlebar-text-color`, `--titlebar-text-color-focused`, `--toggle-thumb-color`, `--vault-profile-color`, `--vault-profile-color-hover`, `--workspace-background-translucent`
<!--/GEN:css:minimal:override-->

Minimal defines a further <!--GEN:css:minimal:own-->
173
<!--/GEN:css:minimal:own--> variables of its own.

### A.2 Host variables Minimal reads without redefining

<!--GEN:css:minimal:readonly-->
`--bases-table-header-icon-display`, `--bold-weight`, `--cursor`, `--divider-color-hover`, `--font-interface`, `--font-monospace`, `--font-smallest`, `--font-text`, `--font-text-override`, `--font-text-size`, `--font-ui-small`, `--frame-left-space`, `--line-height-tight`, `--mono-rgb-100`, `--radius-m`, `--radius-s`, `--shadow-s`, `--size-2-2`, `--size-2-3`, `--size-4-1`, `--size-4-12`, `--size-4-2`, `--size-4-3`, `--size-4-4`, `--size-4-5`, `--size-4-6`, `--size-4-8`, `--table-border-color`, `--table-drag-handle-size`
<!--/GEN:css:minimal:readonly-->

### A.3 Host classes in Minimal's selectors

<!--GEN:css:minimal:hostclasses-->
`HyperMD-codeblock`, `HyperMD-codeblock-bg`, `HyperMD-header`, `HyperMD-header-1`, `HyperMD-header-2`, `HyperMD-header-3`, `HyperMD-header-4`, `HyperMD-header-5`, `HyperMD-header-6`, `HyperMD-list-line`, `HyperMD-quote`, `HyperMD-table-row`, `HyperMD-task-line`, `active`, `app-container`, `backlink-pane`, `bases-embed`, `bases-header`, `bases-table-header-icon`, `bases-toolbar`, `bases-view`, `block-language-base`, `button-container`, `callout`, `callout-content`, `callout-title`, `canvas-display-path`, `canvas-edges`, `canvas-node`, `canvas-node-container`, `canvas-node-label`, `canvas-path-end`, `canvasWrapper`, `checkbox-container`, `clickable-icon`, `cm-active`, `cm-callout`, `cm-content`, `cm-contentContainer`, `cm-editor`, `cm-embed-block`, `cm-error`, `cm-formatting`, `cm-formatting-code`, `cm-formatting-em`, `cm-formatting-header`, `cm-formatting-highlight`, `cm-formatting-link`, `cm-formatting-list-ol`, `cm-formatting-quote`, `cm-formatting-strikethrough`, `cm-formatting-strong`, `cm-formatting-task`, `cm-gutterElement`, `cm-gutters`, `cm-highlight`, `cm-hmd-codeblock`, `cm-hmd-internal-link`, `cm-hmd-table-sep`, `cm-html-embed`, `cm-inline-code`, `cm-line`, `cm-property`, `cm-s-obsidian`, `cm-scroller`, `cm-sizer`, `cm-table-widget`, `collapse-icon`, `combobox-button`, `community-item`, `document-replace`, `document-search`, `document-search-container`, `dropdown`, `el-table`, `embedded-backlinks`, `empty-state-title`, `external-embed`, `external-link`, `file-embed-link`, `has-active-menu`, `highlight-swatch`, `horizontal-tab-nav-item`, `image-embed`, `image-wrapper`, `in-progress`, `inline-embed`, `inline-title`, `internal-embed`, `is-active`, `is-being-renamed`, `is-collapsed`, `is-dragging`, `is-enabled`, `is-flashing`, `is-focused`, `is-fullscreen`, `is-grabbing`, `is-hidden-frameless`, `is-left-sidedock-open`, `is-live-preview`, `is-mobile`, `is-phone`, `is-pinned`, `is-popout-modal`, `is-popout-window`, `is-readable-line-width`, `is-rtl`, `is-selected`, `is-sidedock-collapsed`, `is-tablet`, `is-themed`, `is-translucent`, `list-bullet`, `list-collapse-indicator`, `markdown-embed`, `markdown-embed-content`, `markdown-embed-link`, `markdown-embed-title`, `markdown-preview-section`, `markdown-preview-sizer`, `markdown-preview-view`, `markdown-reading-view`, `markdown-rendered`, `markdown-source-view`, `menu`, `menu-item`, `metadata-add-button`, `metadata-container`, `metadata-properties-heading`, `metadata-property-icon`, `mod-active`, `mod-at-end`, `mod-checkbox`, `mod-clickable`, `mod-cm6`, `mod-confirmation`, `mod-cta`, `mod-highlighted`, `mod-inside-iframe`, `mod-macos`, `mod-primary`, `mod-primary-split`, `mod-publish`, `mod-right`, `mod-root`, `mod-secondary`, `mod-secondary-split`, `mod-settings`, `mod-sidedock`, `mod-stacked`, `mod-success`, `mod-top`, `mod-top-left-space`, `mod-vertical`, `mod-windows`, `mod-working`, `modal`, `modal-button-container`, `modal-container`, `modal-content`, `modal-title`, `nav-buttons-container`, `nav-file-tag`, `nav-files-container`, `nav-folder`, `nav-folder-title`, `nav-folder-title-content`, `node-insert-event`, `outgoing-link-pane`, `page`, `pdf-embed`, `pdf-sidebar-container`, `pdfViewer`, `plugin-editor-status`, `plugin-sync`, `popover`, `print`, `prompt-input`, `publish-changes-add-linked-btn`, `publish-changes-info`, `publish-changes-switch-site`, `publish-section`, `publish-section-header`, `publish-section-header-text`, `reader-mode-content`, `release-notes-view`, `search-input-clear-button`, `search-input-container`, `search-result-file-match`, `search-result-file-matched-text`, `search-results-info`, `setting-hotkey`, `setting-item`, `setting-item-description`, `setting-item-heading`, `setting-item-info`, `setting-item-name`, `setting-search-result-group`, `show-indentation-guide`, `show-view-header`, `side-dock-actions`, `side-dock-ribbon`, `side-dock-ribbon-action`, `side-dock-settings`, `sidebar-toggle-button`, `starter`, `status-bar`, `status-bar-item`, `suggestion-container`, `suggestion-highlight`, `suggestion-item`, `sync-status-icon`, `table-cell-wrapper`, `table-col-btn`, `table-row-drag-handle`, `table-wrapper`, `task-list-item`, `task-list-item-checkbox`, `task-list-label`, `text-icon-button`, `theme-dark`, `theme-light`, `thumbnail`, `title`, `titlebar`, `titlebar-button-container`, `titlebar-text`, `tooltip`, `tree-item`, `tree-item-icon`, `tree-item-inner`, `tree-item-self`, `vertical-tab-header-group-items`, `vertical-tab-nav-item`, `view-action`, `view-actions`, `view-content`, `view-header`, `view-header-nav-buttons`, `view-header-title`, `view-header-title-container`, `view-header-title-parent`, `workspace`, `workspace-drawer`, `workspace-drawer-header`, `workspace-drawer-header-icon`, `workspace-drawer-ribbon`, `workspace-drawer-vault-actions`, `workspace-drawer-vault-switcher`, `workspace-leaf`, `workspace-leaf-content`, `workspace-leaf-resize-handle`, `workspace-ribbon`, `workspace-sidedock-vault-profile`, `workspace-split`, `workspace-tab-container`, `workspace-tab-header`, `workspace-tab-header-container`, `workspace-tab-header-container-inner`, `workspace-tab-header-inner`, `workspace-tab-header-inner-close-button`, `workspace-tab-header-inner-icon`, `workspace-tab-header-inner-title`, `workspace-tab-header-new-tab`, `workspace-tab-header-spacer`, `workspace-tab-header-status-icon`, `workspace-tab-header-tab-list`, `workspace-tabs`
<!--/GEN:css:minimal:hostclasses-->

### A.4 Classes Minimal attaches to `body` / `html` / `:root`

† = not defined by the host stylesheet; set by Style Settings (class toggles), by the Minimal Theme Settings plugin
(not in the acceptance set) or by other plugins.

<!--GEN:css:minimal:rootclasses-->
`is-mobile`, `minimal-focus-mode`†, `show-view-header`, `ribbon-vertical-expand`†, `labeled-nav`†, `vault-profile-top`†, `row-hover`†, `is-focused`, `theme-dark`, `full-file-names`†, `minimal-unstyled-tags`†, `tasks`†, `colorful-active`†, `colorful-headings`†, `hide-help`†, `hide-settings`†, `is-fullscreen`, `is-grabbing`, `is-hidden-frameless`, `minimal-strike-lists`†, `sidebar-color`†, `theme-light`, `borders-none`†, `links-ext-on`†, `links-int-on`†, `metadata-heading-off`†, `minimal-dark-black`†, `minimal-dark-tonal`†, `minimal-icons-off`†, `minimal-light-tonal`†, `minimal-light-white`†, `minimal-status-off`†, `sidebar-tabs-index`†, `sidebar-tabs-square`†, `sidebar-tabs-underline`†, `styled-scrollbar`†, `window-title-off`†
<!--/GEN:css:minimal:rootclasses-->

### A.5 Attributes and view types in Minimal's selectors

Attributes: <!--GEN:css:minimal:attrs-->
`data-task`×131, `value`×63, `data-type`×36, `src`×24, `data-view-type`×6, `width`×5, `data-id`×2, `data-level`×2, `href`×2, `sortable-style`×2
<!--/GEN:css:minimal:attrs-->

`data-type` values (view types Minimal styles): <!--GEN:css:minimal:datatype-->
`style-settings`, `markdown`, `pdf`, `sync`, `git-view`, `all-properties`, `calendar`, `search`
<!--/GEN:css:minimal:datatype-->
