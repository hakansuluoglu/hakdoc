# Vault on-disk format, link resolution and community registry

Compatibility target: Obsidian desktop 1.15.1 (same vault folder must be openable by both apps).
Scope: `.obsidian/` files, vault tree rules, link resolution, metadata-cache persistence, community
registry and install flow, `obsidian://` actions, daily-note / template / unique-note conventions.

## What implementers must do

1. Read and write every file in `.obsidian/` as **pretty-printed JSON, 2-space indent, no trailing newline**, and
   **preserve keys you do not understand** (load whole object, mutate, write whole object). `app.json` and
   `appearance.json` are one logical key/value store split by a fixed list of 15 appearance keys (section 1.2);
   only non-default values are stored, so defaults must come from the table in 1.2.
2. Treat every path segment that starts with `.` as invisible to the vault tree (`.obsidian`, `.trash`, `.git`, dotfiles).
   Config access goes through a separate "adapter" path that can still read/write them.
3. Implement link resolution exactly as section 3.2 (case-insensitive, name index keyed by lower-cased file name,
   `.md` is the only omittable extension, suffix match, same-folder-prefix preference, shorter path wins). Use the
   test vectors in 3.3 as unit tests.
4. Implement `fileToLinktext` / `generateMarkdownLink` per 3.4-3.5 and the rename link-update rule per 2.8
   (a link is rewritten only if the set of files it resolves to changed).
5. Keep the metadata cache in IndexedDB as two stores: `file` (path -> `{mtime,size,hash}`) and `metadata`
   (sha-256 of content -> parsed metadata); reuse an entry only when both `mtime` and `size` match (section 4).
6. Install plugins/themes server-side with the flow in section 5: registry list -> `manifest.json` at repo `HEAD` ->
   `versions.json` fallback when `minAppVersion` is too new -> three release assets at
   `https://github.com/<repo>/releases/download/<version>/<file>` (tag is the bare version string).
7. Core-plugin settings that third-party plugins read (`daily-notes.json`, `templates.json`, `zk-prefixer.json`)
   must keep the exact key names and defaults in section 6.
8. Per-device state (base font size, "community plugins enabled" switch, update-check flags) is **not** in the vault;
   Obsidian keeps it in `localStorage`. HakDoc should do the same per browser (section 1.11) and must not write it
   into `.obsidian/`.

## 0. Evidence and conventions

- "(verified: live)" = observed on an isolated Obsidian 1.15.1 instance (own profile, own scratch vault) driven over
  the DevTools protocol; files it wrote into the scratch vault's `.obsidian/` were read back from disk.
- "(verified: bundle)" = read from the extracted 1.15.1 renderer/main bundle; behaviour restated here in our own words.
- "(verified: public)" = public docs / public registry files / MIT-licensed `obsidian.d.ts`.
- "(inferred)" = reasoned from the above, not directly observed.
- The live community-plugin/theme **install** was not executed (blocked by the session's permission system); the
  install flow in section 5 is from bundle reading plus plain HTTP checks that the URL templates return 200.
- Raw dumps are in `.research/live/vaultfmt/` (git-ignored). Nothing from them is reproduced here except
  identifiers, key names and values the scratch instance wrote to its own files.
- Paths are vault-relative, `/`-separated, no leading slash, unless stated otherwise. "config dir" = `.obsidian`
  unless overridden per device (1.1).

---

## 1. Config folder (`.obsidian/`)

### 1.1 General rules

| Rule | Detail | Evidence |
|---|---|---|
| Location | `vault.configDir`, default `.obsidian`. A per-device override is stored in localStorage key `<appId>-config`; a valid name starts with `.`, is not exactly `.`, and contains no forbidden filename characters. | verified: bundle |
| Encoding | UTF-8 JSON, `JSON.stringify(value, null, 2)`, no trailing newline. A fresh `app.json` is exactly `{}` (2 bytes). | verified: live |
| Missing file | Reading a missing config file yields `null` (not an error); the consumer falls back to defaults. Unparseable JSON is logged and treated as "no data". | verified: bundle |
| Write timing | `app.json` + `appearance.json`: both rewritten together ~1 s after the last `setConfig`. `core-plugins.json`: ~500 ms after an enable/disable. `community-plugins.json`: ~1 s. Plugin data files: immediately on `saveData`. `workspace*.json`: debounced after layout changes and on quit. | verified: bundle |
| Unknown keys | `app.json` round-trips unknown keys (they stay in `app.json`). Plugin data files are written whole from the in-memory object. | verified: live (wrote `zzUnknownKey`, it persisted in `app.json`) |
| External change | A change to `app.json`/`appearance.json` on disk (detected by mtime newer than the app's last own write) reloads the store ~500 ms later and fires `config-changed` per changed/removed key. `<id>.json` of an enabled core plugin, `hotkeys.json`, `types.json`, and `plugins/<id>/data.json` of an enabled community plugin are likewise re-read (the latter calls the plugin's optional `onExternalSettingsChange`) only if the file mtime is newer than the app's own last save. | verified: bundle |
| Hidden from vault | Nothing under the config dir appears in `vault.getFiles()`; it is reachable only through `vault.adapter` and the config helpers. | verified: live |

HakDoc consequence: because several browser clients share one vault, the server should broadcast config-file changes
and each client should apply the "re-read if newer than my last own write" rule above. (inferred)

### 1.2 `app.json` and `appearance.json`

One in-memory map (`vault.config`), accessed with `vault.getConfig(key)` / `vault.setConfig(key, value)` (not in the
public typings, but widely used by plugins). On load: `config = {...appearance.json, ...app.json}` (app wins on
conflict). On save: keys in the **appearance list** go to `appearance.json`, every other key (including unknown ones)
goes to `app.json`. `getConfig` returns the stored value, else the default from the table; arrays/objects are returned
as deep copies. `setConfig(key, undefined)` deletes the key. (verified: bundle + live)

Appearance list (exactly these 15 keys): `accentColor`, `theme`, `cssTheme`, `enabledCssSnippets`, `showViewHeader`,
`showRibbon`, `nativeMenus`, `translucency`, `textFontFamily`, `interfaceFontFamily`, `monospaceFontFamily`,
`baseFontSize`, `baseFontSizeAction`, `floatingNavigation`, `autoFullScreen`. (verified: bundle; live check: `theme`,
`accentColor`, `baseFontSize`, `textFontFamily`, `showViewHeader`, `showRibbon` landed in `appearance.json`;
`showInlineTitle`, `alwaysUpdateLinks`, `tabSize`, ... landed in `app.json`)

Only values the user changed are present in the files. Defaults (verified: bundle defaults table; spot-checked live):

| Key | File | Type | Default | Values / meaning |
|---|---|---|---|---|
| `alwaysUpdateLinks` | app | bool | `false` | Rewrite links on rename without asking (2.8) |
| `newFileLocation` | app | string | `"root"` | `root` \| `current` (folder of active file) \| `folder` |
| `newFileFolderPath` | app | string | `"/"` | Used when `newFileLocation == "folder"` |
| `attachmentFolderPath` | app | string | `"/"` | `/` = vault root; `./` (or `.`) = same folder as the note; `./name` = subfolder `name` under the note's folder; anything else = that vault folder (2.7). UI placeholder name: `Attachments` |
| `useMarkdownLinks` | app | bool | `false` | `false` = `[[wikilinks]]` |
| `newLinkFormat` | app | string | `"shortest"` | `shortest` \| `relative` \| `absolute` (3.4) |
| `showUnsupportedFiles` | app | bool | `false` | Show files with unregistered extensions in file explorer / suggestions |
| `userIgnoreFilters` | app | string[] \| null | `null` | "Excluded files" (2.1). UI writes `null` when the list becomes empty |
| `promptDelete` | app | bool | `true` | Confirm before delete |
| `trashOption` | app | string | `"system"` | `system` \| `local` (`.trash/`) \| `none` (permanent) |
| `deleteUnlinkedAttachments` | app | string | `"ask"` | `ask` \| `always` \| `never` — attachments only linked from the deleted note |
| `openBehavior` | app | string | `""` | `""` = restore last layout; `new` = new note; `daily` = daily note; `file:<vault path>` = specific file |
| `focusNewTab` | app | bool | `true` | |
| `defaultViewMode` | app | string | `"source"` | `source` (editing) \| `preview` (reading) for new tabs |
| `livePreview` | app | bool | `true` | Editing mode: live preview vs. raw source |
| `showInlineTitle` | app | bool | `true` | |
| `readableLineLength` | app | bool | `true` | |
| `strictLineBreaks` | app | bool | `false` | |
| `propertiesInDocument` | app | string | `"visible"` | `visible` \| `hidden` \| `source` |
| `foldHeading` | app | bool | `true` | |
| `foldIndent` | app | bool | `true` | |
| `showLineNumber` | app | bool | `false` | |
| `showIndentGuide` | app | bool | `true` | |
| `rightToLeft` | app | bool | `false` | |
| `autoPairBrackets` | app | bool | `true` | |
| `autoPairMarkdown` | app | bool | `true` | |
| `smartIndentList` | app | bool | `true` | |
| `useTab` | app | bool | `true` | Indent with tabs |
| `tabSize` | app | number | `4` | UI range 2-8; also exposed as CSS `--indent-size` on `body` |
| `autoConvertHtml` | app | bool | `true` | Convert pasted HTML to Markdown |
| `spellcheck` | app | bool | `true` | Spellcheck languages themselves are per-device (localStorage `spellcheck-languages`) |
| `vimMode` | app | bool | `false` | |
| `pdfExportSettings` | app | object | `{pageSize:"Letter", landscape:false, margin:"0", downscalePercent:100}` | Extra keys may be present; round-trip the object |
| `uriCallbacks` | app | bool | `false` | In the defaults table, but the effective switch for x-callback is the localStorage flag `uri-callbacks` |
| `mobilePullAction` | app | string | `"command-palette:open"` | Command id run on pull-down (mobile) |
| `mobileQuickRibbonItem` | app | string | `""` | Ribbon item id |
| `mobileToolbarCommands` | app | string[] | 21 command ids: `editor:undo`, `editor:redo`, `editor:insert-wikilink`, `editor:insert-embed`, `editor:insert-tag`, `editor:attach-file`, `editor:set-heading`, `editor:toggle-bold`, `editor:toggle-italics`, `editor:toggle-strikethrough`, `editor:toggle-highlight`, `editor:toggle-code`, `editor:toggle-blockquote`, `editor:toggle-comments`, `editor:insert-link`, `editor:toggle-bullet-list`, `editor:toggle-numbered-list`, `editor:toggle-checklist-status`, `editor:indent-list`, `editor:unindent-list`, `editor:configure-toolbar` | |
| `settingsPopoutWindow` | app | bool | `true` | Desktop only |
| `theme` | appearance | string | `"system"` | Base colour scheme: `obsidian` = dark, `moonstone` = light, `system` = follow OS |
| `cssTheme` | appearance | string | `""` | Community theme **name** (= folder under `themes/`); `""` = default theme |
| `enabledCssSnippets` | appearance | string[] | `[]` | Snippet file names without `.css` |
| `accentColor` | appearance | string | `""` | CSS colour, e.g. `#ff8800`; `""` = default accent |
| `baseFontSize` | appearance | number | (none; effective 16) | Legacy seed only: 1.15 keeps the live value per device in localStorage `<appId>-base-font-size`, clamped 10-30; the config value is copied there when the local value is absent |
| `baseFontSizeAction` | appearance | bool | `false` | Ctrl+scroll / pinch changes font size |
| `interfaceFontFamily` | appearance | string | `""` | |
| `textFontFamily` | appearance | string | `""` | Legacy key `editorFontFamily` is migrated to this on load |
| `monospaceFontFamily` | appearance | string | `""` | |
| `translucency` | appearance | bool | `false` | Desktop window effect; ignore |
| `nativeMenus` | appearance | bool \| null | `null` | `null` means "on" on macOS, "off" elsewhere; ignore |
| `showViewHeader` | appearance | bool | `true` | Tab title bar |
| `showRibbon` | appearance | bool | `true` | Special: if the key is absent at startup the app writes it explicitly — `false` when the config dir did not exist yet (brand-new vault), `true` otherwise |
| `floatingNavigation` | appearance | bool | `true` | Mobile |
| `autoFullScreen` | appearance | bool | `true` | Mobile |

`hotkeys` and `types` also appear in the bundle's defaults table (both `{}`) but live in their own files (1.5, 1.8);
never put them in `app.json`. (verified: bundle)

A fresh vault, after first launch, contains exactly: `app.json` = `{}`, `appearance.json` = `{"showRibbon": false}`,
`core-plugins.json`, `workspace.json`. (verified: live)

### 1.3 `core-plugins.json`

Object map `coreId -> boolean` covering every core plugin the build knows (verified: live). Written by the core-plugin
manager. Reading rules (verified: bundle):

- Object: used as is. An id missing from the map is enabled iff the plugin's built-in default is "on" (and the file is
  then rewritten with the id added).
- Array of ids (legacy format): each id of a fixed legacy list is treated as `true` if present in the array, `false`
  otherwise; an optional object in `core-plugins-migration.json` is merged underneath. The file is rewritten as a map.
- `managed-plugins.json` (enterprise policy bookkeeping, keys `core/<id>` -> `{defaultEnabledOn: ISO date}`) may exist;
  HakDoc should ignore but not delete it.

Ids and defaults in 1.15.1 (verified: live, fresh vault):

| On by default | Off by default |
|---|---|
| `file-explorer`, `global-search`, `switcher`, `graph`, `backlink`, `canvas`, `outgoing-link`, `tag-pane`, `properties`, `page-preview`, `daily-notes`, `templates`, `note-composer`, `command-palette`, `editor-status`, `bookmarks`, `outline`, `word-count`, `file-recovery`, `sync`, `bases` | `footnotes`, `slash-command`, `zk-prefixer`, `random-note`, `slides`, `audio-recorder`, `workspaces`, `publish`, `webviewer` |

HakDoc must write `true/false` for the ids it implements and carry over the values of ids it does not implement
unchanged. (inferred)

### 1.4 `community-plugins.json`

JSON array of **enabled** plugin ids, in enable order, e.g. `["dataview", "templater-obsidian"]` (verified: live).
Installed-but-disabled plugins are simply absent. Non-array content is treated as `[]`. Load order at startup is the
array order; ids without a readable manifest are skipped (verified: bundle).

The master switch "community plugins on / Restricted mode off" is **not** in this file: it is the localStorage key
`enable-plugin-<appId>` with value `"true"`/`"false"` (verified: live). When plugins exist on disk and the key was
never set, Obsidian shows a trust dialog and loads no theme/snippets until answered. HakDoc needs an equivalent
per-vault consent stored outside the vault. (inferred)

### 1.5 `hotkeys.json`

Object map `commandId -> Hotkey[]` holding only **user overrides**; absent file or `{}` = all defaults (verified: live).

```
Hotkey = { "modifiers": Modifier[], "key": string }
Modifier = "Mod" | "Ctrl" | "Meta" | "Shift" | "Alt"
```

- `Mod` = Cmd on macOS, Ctrl elsewhere. `key` is a `KeyboardEvent.key`-style name; letters are stored upper-case
  (`"S"`, `"Enter"`, `"F2"`, `"]"`, `"Tab"`). (verified: live, default hotkey table)
- A hotkey object may instead carry `code` (a `KeyboardEvent.code` value); when present it takes precedence over
  `key`, and codes of the form `KeyX` are reduced to the letter `X`. Tolerate and round-trip it. (verified: bundle)
- An override **replaces** the command's default hotkeys entirely; an empty array means "no hotkey" (default removed).
  (verified: live — wrote `"app:open-help": []`; bundle — defaults are only used for ids absent from the map)
- Command ids are `<pluginId>:<commandId>` for plugin commands (`dataview:dataview-force-refresh-views`) and
  `<area>:<name>` for built-ins (`editor:save-file`, `app:open-settings`, `workspace:next-tab`).

### 1.6 `workspace.json` and `workspace-mobile.json`

Desktop layouts go to `workspace.json`, mobile (phone/tablet UI) to `workspace-mobile.json`; the two never mix
(verified: bundle + live via mobile emulation). Written directly with 2-space JSON. Both are device-local state:
the bundle's sync code skips exactly these two config files (verified: bundle). HakDoc should pick the file by form
factor, and because several browsers share one vault it should treat them as last-writer-wins (inferred).

Top level (verified: live):

| Key | Type | Notes |
|---|---|---|
| `main` | Split node | Root editor area. Always forced to `direction: "vertical"` on load |
| `left` | Sidedock node (desktop) or mobile-drawer node | Left sidebar |
| `right` | Sidedock node / mobile-drawer node | Right sidebar |
| `left-ribbon` | `{ "hiddenItems": { [ribbonItemId]: boolean } }` | Key order = ribbon order; value `true` = hidden. Item id is `<pluginId>:<title>` e.g. `switcher:Open quick switcher`, `daily-notes:Open today's daily note` |
| `floating` | node of type `floating` whose children are `window` nodes | Only present when pop-out windows exist (desktop). HakDoc has no pop-outs: do not render it, but carry the value over unchanged when rewriting the file (rule 1) |
| `active` | string | Id of the focused leaf |
| `lastOpenFiles` | string[] | Recently opened or created vault paths, most recent first, capped per kind: 25 Markdown, 10 canvas, 10 images, 10 other (verified: bundle). Renames update the stored paths |

Node shapes (verified: live + bundle serializers). Every node has `id` (16 lower-case hex chars) and `type`; any node
may carry `dimension` (number, percentage of the parent split; omitted when unset):

| `type` | Extra fields |
|---|---|
| `split` | `children: Node[]`, `direction: "vertical" \| "horizontal"`. `vertical` = children side by side (columns); `horizontal` = stacked top-to-bottom |
| `tabs` | `children: Leaf[]`, `currentTab?: number` (omitted when 0), `stacked?: true` (omitted when false) |
| `leaf` | `state: ViewState`, `pinned?: true`, `group?: string` (linked-tab group id; omitted when none) |
| sidedock: `split` at top level of `left`/`right` | as `split` plus `width: number` (px, default 300) and `collapsed?: true` (omitted when open). Direction is forced to `horizontal` on load |
| `mobile-drawer` (mobile `left`/`right`) | `children: Leaf[]` directly (no `tabs` level), `currentTab: number` (always written), `pinned?: true`, `pinnedSize?: number` |
| `floating`, `window` | desktop pop-outs; `window` is a vertical split with size/position data |

```
ViewState = {
  "type": string,          // view type, e.g. "markdown", "file-explorer", "empty"
  "state": object,         // view-specific, see below
  "pinned"?: true,         // duplicated from the leaf when pinned
  "icon": string,          // icon id of the view at save time, e.g. "lucide-file"
  "title": string          // display text at save time, e.g. "Home"
}
```

`icon`/`title` let the app paint tab headers for **deferred** views before the view (or the plugin that owns it) has
loaded; an unknown `type` must be kept as a placeholder tab and written back unchanged so that a plugin's views
survive while the plugin is disabled. (verified: live shape; deferral behaviour: bundle)

View-specific `state` observed (verified: live; defaults shown):

| View `type` | `state` |
|---|---|
| `empty` | `{}` |
| `markdown` | `{ file: "<path>", mode: "source" \| "preview", source: boolean }` — `source: true` = raw source mode, `false` = live preview (only meaningful when `mode` is `source`). May also carry `backlinks: boolean` |
| `image` | `{ file: "<path>" }` |
| `audio`, `video`, `pdf` | `{ file: "<path>" }` at minimum (inferred from the shared file-view base; not captured live — round-trip extra keys) |
| `canvas` | `{ file, viewState: { x, y, zoom } }` |
| `file-explorer` | `{ sortOrder: "alphabetical", autoReveal: false, showSearch: false, searchQuery: "" }` |
| `search` | `{ query: "", matchingCase: false, explainSearch: false, collapseAll: false, extraContext: false, sortOrder: "alphabetical" }` |
| `bookmarks` | `{ showSearch: false, searchQuery: "" }` |
| `backlink` | `{ collapseAll: false, extraContext: false, sortOrder: "alphabetical", showSearch: false, searchQuery: "", backlinkCollapsed: false, unlinkedCollapsed: true }` (+ `file` when bound to a file) |
| `outgoing-link` | `{ linksCollapsed: false, unlinkedCollapsed: true }` |
| `tag` | `{ sortOrder: "frequency", useHierarchy: true, showSearch: false, searchQuery: "" }` |
| `all-properties` | `{ sortOrder: "frequency", showSearch: false, searchQuery: "" }` |
| `outline` | `{ followCursor: false, showSearch: false, searchQuery: "" }` |
| `graph` | `{}` (options live in `graph.json`) |

Default desktop layout of a new vault (verified: live): `main` = one `tabs` with one `empty` leaf; `left` = one `tabs`
with `file-explorer`, `search`, `bookmarks`, width 300, open; `right` = one `tabs` with `backlink`, `outgoing-link`,
`tag`, `all-properties`, `outline`, width 300, `collapsed: true`. Default mobile layout: `left` drawer =
`file-explorer`, `search`, `tag`, `all-properties`, `bookmarks`; `right` drawer = `backlink`, `outgoing-link`, `outline`.

Load fallbacks (verified: bundle): missing `main` -> a single empty tab, and if `lastOpenFiles[0]` exists it is
opened; missing `left`/`right` -> empty sidebars (right collapsed on desktop, left collapsed on mobile); `active`
pointing into a collapsed sidebar is not focused. Registered view types (built-ins): `markdown`, `image`, `audio`,
`video`, `pdf`, `canvas`, `bases`, `empty`, `file-explorer`, `search`, `graph`, `localgraph`, `backlink`,
`outgoing-link`, `tag`, `all-properties`, `file-properties`, `bookmarks`, `outline`, `release-notes`, `sync`
(verified: live registry dump).

### 1.7 Per-core-plugin files (`.obsidian/<coreId>.json`)

Each core plugin stores its options object in `<configDir>/<its id>.json`; the file appears only after the first
save. Absent file = defaults. (verified: bundle + live)

| File | Shape (keys optional unless stated) | Defaults / notes | Evidence |
|---|---|---|---|
| `daily-notes.json` | `{ folder: string, format: string, template: string }` | see section 6 | live |
| `templates.json` | `{ folder: string, dateFormat: string, timeFormat: string }` | see section 6 | live |
| `zk-prefixer.json` | `{ folder: string, template: string, format: string }` | see section 6 | live |
| `switcher.json` | `{ showExistingOnly: bool, showAttachments: bool, showAllFileTypes: bool }` | `false`, `true`, `false` | live |
| `command-palette.json` | `{ pinned: string[] }` | command ids, in pin order | live |
| `page-preview.json` | `{ [hoverSourceId]: boolean }` | `true` = Mod key required to show the hover preview for that source; absent = the source's registered default. Built-in sources: `search`, `preview` (default false), `editor`, `tab-header`, `file-explorer`, `properties`, `bookmarks`, `outline`, `bases`, `graph` (all default true); plugins add their own via `registerHoverLinkSource` | live + bundle |
| `backlink.json` | `{ backlinkInDocument: boolean }` | absent/false | bundle |
| `bookmarks.json` | `{ items: BookmarkItem[] }` | see below | live |
| `graph.json` | flat object: `collapse-filter`, `search`, `showTags`, `showAttachments`, `hideUnresolved`, `showOrphans`, `collapse-color-groups`, `colorGroups` (array), `collapse-display`, `showArrow`, `textFadeMultiplier`, `nodeSizeMultiplier`, `lineSizeMultiplier`, `collapse-forces`, `centerStrength`, `repelStrength`, `linkStrength`, `linkDistance`, `scale`, `close` | written when the global graph view is first opened | live |
| `file-recovery.json` | `{ intervalMinutes: number, keepDays: number }` | `5`, `7` | live |
| `note-composer.json` | `{ askBeforeMerging: bool, replacementText: "link" \| "embed" \| "none", template: string }` | `true`, `"link"`, none | live + bundle |
| `canvas.json` | `{ snapToObjects: bool, snapToGrid: bool, newFileLocation, newFileFolderPath, defaultWheelBehavior: "pan" \| "zoom", defaultModDragBehavior, cardLabelVisibility: "always" \| "hover" \| "never", zoomBreakpoint: number }` | `true`, `true`, `"root"`, -, `"pan"`, `"menu"`, `"always"`, `0` | bundle (file not written live) |
| `workspaces.json` | `{ workspaces: { [name]: Layout & { mtime: string } }, active: string }` | each layout has the same keys as `workspace.json` minus `lastOpenFiles` | live |
| `webviewer.json` | `{ openExternalURLs: bool, enableAdblocking: bool, ... }` | `true`, `true` | bundle |
| `types.json` | see 1.8 | written by the property type manager, not a core plugin | live |
| `sync.json`, `publish.json` | service state | out of scope; never modify | - |

`BookmarkItem` (verified: live; all items have `type` and `ctime` in ms; `title` optional):

| `type` | Fields |
|---|---|
| `file` | `path`, optional `subpath` (`#Heading` or `#^block`) |
| `folder` | `path` |
| `search` | `query` |
| `url` | `url` |
| `graph` | `options` (graph settings object), `title` (verified: bundle; not created live) |
| `group` | `items: BookmarkItem[]` (nested), `title` |

On file/folder rename the app rewrites matching `path` values (verified: bundle).

### 1.8 `types.json` (property types)

`{ "types": { [propertyName]: widgetId } }` — only **explicitly assigned** types plus the three built-ins that are
always written (`aliases: "aliases"`, `cssclasses: "multitext"`, `tags: "tags"`). Widget ids: `text`, `multitext`,
`number`, `checkbox`, `date`, `datetime`, `aliases`, `tags` (user-assignable) and `file`, `folder`, `property`
(internal). Properties without an entry get an inferred widget from the values seen in the vault (e.g. `created:
2026-01-02` -> `date`, `count: 3` -> `number`, `done: true` -> `checkbox`). (verified: live)

### 1.9 `plugins/<id>/`

| File | Required | Notes |
|---|---|---|
| `manifest.json` | yes | Fields in the public `PluginManifest` typing: `id`, `name`, `version`, `minAppVersion`, `description`, `author`, `authorUrl?`, `isDesktopOnly?`. `fundingUrl?` (string, or an object of label -> URL per the public plugin docs) is also read by the plugin browser (verified: bundle). Runtime adds `dir` (never written). Validity check on load: `id` matches `^[a-zA-Z0-9._-]+$`, is not `.`/`..`/`__proto__`, does not end with `.`, is not a Windows device name (`con`, `prn`, `aux`, `nul`, `com1-9`, `lpt1-9`, optionally followed by an extension); `name` is a string; `version`/`author`/`description` are string or absent. An `author` equal to "obsidian" (any case) is blanked. |
| `main.js` | yes | CommonJS bundle; loaded with a `require` shim (see the plugin-loader spec). An inline base64 source map comment is stripped before evaluation unless the file ends with the marker comment `/* nosourcemap */` (the installer appends that marker after stripping). |
| `styles.css` | no | Injected as a `<style>` element **before** the theme's style element while the plugin is enabled |
| `data.json` | no | Whatever the plugin passes to `saveData()`; `loadData()` returns `null` when absent. 2-space JSON |

The folder name is normally the id but need not be: all folders under `plugins/` are scanned and keyed by the `id`
inside `manifest.json`; when two folders declare the same id, the one whose folder name equals the id wins
(verified: bundle). Uninstall = disable + recursive delete of the folder (so `data.json` is lost). A fresh install into
a folder that is not currently a valid plugin but has a stale `data.json` renames it to `data.json.bak` first
(verified: bundle).

Enable gating (verified: bundle): a plugin is refused when its id/version is on the deprecation list (5.4), when
`isDesktopOnly` is true on a non-desktop platform, or when blocked by organisation policy. HakDoc is the
"non-desktop" case.

### 1.10 `themes/` and `snippets/`

- `themes/<Name>/manifest.json` + `themes/<Name>/theme.css`. A theme folder is accepted only if `theme.css` exists and
  `manifest.json` parses with `name` **equal to the folder name**; the name must be non-empty, contain no `/` or `\`,
  no `..`, not start with `.`. Manifest fields: `name`, `version`, `minAppVersion`, `author`, `authorUrl?`,
  `fundingUrl?`. (verified: bundle for the checks; field list from a real theme manifest fetched from its public repo)
- Legacy single-file themes `themes/<Name>.css` are still listed (shown as "Legacy") and loadable. (verified: bundle)
- Active theme = `cssTheme` in `appearance.json`. Theme CSS is placed in one dedicated `<style>` element; enabled
  snippets follow it, one `<style>` each, **in alphabetical snippet-name order** (the list is sorted, the enabled set
  filters it). (verified: bundle)
- `snippets/<name>.css`: any `.css` file not starting with `.`. Enabled names (without extension) are listed in
  `enabledCssSnippets`. (verified: bundle)
- File changes under `themes/` and `snippets/` are hot-reloaded. (verified: bundle)

### 1.11 Per-device state that is NOT in the vault

Stored in browser `localStorage` (verified: live keys + bundle key list). `app.loadLocalStorage(key)` /
`app.saveLocalStorage(key, value)` namespace the key as `<appId>-<key>` and JSON-encode the value; plugins use these
two methods too.

| Key | Meaning |
|---|---|
| `enable-plugin-<appId>` | `"true"`/`"false"`: community plugins allowed in this vault on this device (not namespaced the usual way) |
| `<appId>-config` | config-dir override |
| `<appId>-base-font-size` | number 10-30 |
| `<appId>-plugin-automatically-check-for-updates`, `<appId>-last-plugin-update-check` | update check switch / timestamp (re-check when older than 3 days) |
| `<appId>-recent-commands`, `<appId>-recent-searches`, `<appId>-tag-pane-fold`, `<appId>-note-fold-<path>`, `<appId>-canvas-<...>`, `<appId>-page-preview-unfold-properties`, `<appId>-last-startup` | UI memory |
| `uri-callbacks`, `local-themes`, `spellcheck-languages`, `vim`, `communityPluginSortOrder`, `communityThemeSortOrder` | global (not per vault) |

`appId` is the vault id: 16 lower-case hex characters chosen when the vault is first registered on that device
(Obsidian keeps the id -> path map in its own profile, outside the vault). It is **not stored in the vault**, so the
same folder has a different id on each device. HakDoc must mint a stable id per vault per server and expose it as
`app.appId`. (verified: live; "not stored in vault" verified by searching the scratch vault's whole `.obsidian/`
for the id — no occurrence)

---

## 2. Vault rules

### 2.1 What is in the vault tree

- A path is excluded from the tree if **any** segment starts with `.` — applies to files and folders at any depth
  (`.obsidian/`, `.trash/`, `.git/`, `.DS_Store`, `.hidden/secret.md`, `x/.dotfile.md`). No other name is excluded;
  there is no built-in ignore for `node_modules` etc. (verified: live + bundle)
- Every other file is in the tree **regardless of extension**: `vault.getFiles()` returned `data.xyz` and
  `table.csv`. "Unsupported" files are only filtered in UI (file explorer, link suggestions, quick switcher) unless
  `showUnsupportedFiles` is on. (verified: live for `getFiles`; UI filtering: bundle/public help)
- `vault.adapter.list("/")` (the raw adapter) **does** return dot entries. `vault.create(".x.md")` writes the file but
  then fails because the created file never enters the tree. (verified: live)
- `userIgnoreFilters` ("Excluded files") does **not** remove files from the tree, the metadata cache or link
  resolution. It only marks paths as ignored (`metadataCache.isUserIgnored(path)`) for search, graph, backlink/unlinked
  mentions, suggestions ranking. Matching: each entry is trimmed; an entry longer than 2 chars that starts and ends
  with `/` is a case-insensitive regular expression tested against the vault path; any other entry is a
  case-insensitive **path prefix** (`Templates/` ignores `Templates/T1.md` and `templates/t1.md`, not
  `Notes/Templates/x.md`). (verified: live + bundle)
- Root folder: `path` is `"/"`, `name` is `""`, `parent` is `null`. For children, `path` has no leading slash
  (`"Notes/Alpha.md"`). `TFile` own fields: `path`, `name`, `basename`, `extension` (lower-cased, without dot),
  `stat {ctime, mtime, size}` (ms, bytes), `parent`, `vault`. `TFolder`: `path`, `name`, `children`, `parent`,
  `vault`. (verified: live)
- Name parts (verified: bundle): `extension` = text after the last `.` in the file name, lower-cased, and `""` when
  there is no dot, the dot is the first character, or the dot is the last character; `basename` = name without that
  extension.

### 2.2 Extensions and view types

(verified: live `viewRegistry` dump)

| View type | Extensions |
|---|---|
| `markdown` | `md` |
| `image` | `bmp`, `png`, `jpg`, `jpeg`, `gif`, `svg`, `webp`, `avif` |
| `audio` | `mp3`, `wav`, `m4a`, `3gp`, `flac`, `ogg`, `oga`, `opus` |
| `video` | `mp4`, `webm`, `ogv`, `mov`, `mkv` |
| `pdf` | `pdf` |
| `canvas` | `canvas` (core plugin `canvas`) |
| `bases` | `base` (core plugin `bases`) |

The same extension set is embeddable with `![[...]]`. Plugins extend the map with `registerExtensions(exts, viewType)`.
"Attachment" in Obsidian's logic = any extension other than `md`, `canvas`, `base` (verified: bundle). Opening a file
with no registered view hands it to the OS default app on desktop; HakDoc should offer a download. (inferred)

### 2.3 File and folder names

(verified: live on macOS + bundle for the other platforms)

- Forbidden in any path segment on **all** platforms: `:` (plus the separators: `/` always splits segments, and a
  `\` passed to the API is first normalised into `/`, so `a\b.md` means file `b.md` in folder `a` — verified: live). On **Android** additionally `* ? < > "`. On
  **Windows** the forbidden set is `* " \ / < > : | ?`, names may not end with `.` or space, and the base name may not
  be a device name (`CON`, `PRN`, `AUX`, `NUL`, `COM1-9`, `LPT1-9`).
- `vault.create`/`rename` throw on a violation, and throw `Path "…" is outside the vault.` when a `..` segment is
  present. Control characters (U+0000-U+001F) typed into a rename are replaced with spaces and the name trimmed.
- Characters that are legal in file names but **break links**: `# ^ [ ] |`. Obsidian allows creating such files
  (verified: live — `hash#x.md`, `caret^x.md`, `br[x].md`, `pipe|x.md` were created through the API); the bundle keeps
  this second character class separately and uses it to warn in the UI and to reject suggested attachment names
  (warning behaviour: inferred).
- Because one vault may be opened from several OSes, HakDoc should apply the **union** (Windows) rule set when the
  user names a file in the UI, and only the platform-minimum (`\ / :`) rule in the plugin-facing API. (inferred;
  matches Obsidian Sync guidance)

### 2.4 `normalizePath(path)`

(verified: live outputs + bundle)

1. Collapse every run of `/` or `\` into a single `/`.
2. Strip leading and trailing `/`.
3. If the result is empty, return `/`.
4. Replace U+00A0 (no-break space) and U+202F (narrow no-break space) with a regular space.
5. Unicode-normalise to NFC.

It does **not** trim spaces, resolve `.` or `..`, or change case.

| Input | Output |
|---|---|
| `""`, `"/"`, `"//"` | `"/"` |
| `"a//b/"`, `"/a/b"` | `"a/b"` |
| `"a\b\c"` | `"a/b/c"` |
| `"  a/b  "` | `"  a/b  "` (unchanged) |
| `"a/./b"`, `"a/../b"`, `"./a"` | unchanged |

The desktop adapter keeps a map from normalised path to the real on-disk spelling (macOS may store NFD); HakDoc's
server should do the same so that a file whose on-disk name is NFD is still addressed by its NFC path. (verified:
bundle; recommendation inferred)

### 2.5 Case sensitivity

- Paths in the tree keep on-disk case. `vault.getAbstractFileByPath` / `getFileByPath` / `getFolderByPath` are
  **exact-case** lookups. (verified: live — `"home.md"` returned null for `Home.md`)
- `vault.getAbstractFileByPathInsensitive(path)` is a case-insensitive lookup and is what "does this name already
  exist?" checks use (`getAvailablePath`, new-file creation, daily notes). (verified: live)
- Link resolution is always case-insensitive (3.2).
- The desktop adapter probes the file system once at startup (writes a temp file `.OBSIDIANTEST`, checks the
  lower-case spelling, deletes it) and sets `adapter.insensitive`. `adapter.exists(path, sensitive?)`: on an
  insensitive FS, `exists("home.md")` is true and `exists("home.md", true)` is false. (verified: live + bundle)
- The Pi's file system is case-sensitive but the same folder will be opened on macOS/iOS: HakDoc should refuse to
  create a sibling whose name differs only by case. (inferred)

### 2.6 New-note location and naming

- `fileManager.getNewFileParent(sourcePath, newFilePath?)` for Markdown (verified: live):
  `root` -> vault root; `current` -> folder of `sourcePath` (falls back to root if it does not exist); `folder` ->
  `newFileFolderPath` if that folder exists, else root. Other extensions can register their own parent resolver
  (canvas does, with its own `newFileLocation`/`newFileFolderPath` in `canvas.json`); unknown extensions fall back to
  the Markdown rule.
- Default name is the localised "Untitled" (`Untitled.md`); folders `Untitled`. (verified: live)
- Collision rule `vault.getAvailablePath(pathWithoutExt, ext)`: try `name.ext`, then `name 1.ext`, `name 2.ext`, ...
  using the case-insensitive existence check. (verified: live — `Home` -> `Home 1.md`)
- `createNewFile`/`createNewMarkdownFile(folder, name, content?)`: trims the name, drops a redundant extension,
  normalises, applies the collision rule, creates missing parent folders. (verified: bundle)
- Creating a note from an unresolved link: if the link text contains `/` it is taken as a vault path (folders are
  created); otherwise the new-file location rule applies with the linking note as source. (verified: bundle)

### 2.7 Attachment location — `fileManager.getAvailablePathForAttachment(filename, sourcePath?)`

(verified: live, all rows)

Source file = the file at `sourcePath` if given and it exists, else the active file. With `base`/`ext` split from
`filename`:

| `attachmentFolderPath` | Target folder |
|---|---|
| `/` | vault root |
| `.` or `./` | folder of the source file (root if no source) |
| `./sub` | `<source folder>/sub` |
| `some/folder` | that vault folder |

Then: the base name is sanitised (each of `: # | ^ \`, CR, LF, `%%`, `[[`, `]]` becomes a space, whitespace runs
collapse, trimmed; cut to 250 chars); the target folder is **created if missing** as a side effect; the result is
`getAvailablePath(folder + base, ext)`, i.e. ` 1`, ` 2` suffixes on collision.

| Config | Call | Result |
|---|---|---|
| `./assets` | (`pic.png`, `Home.md`) | `assets/pic.png` |
| `./assets` | (`photo.png`, `Notes/Beta.md`) | `Notes/assets/photo.png` |
| `/` | (`photo.png`, `Notes/Beta.md`) | `photo.png` |
| `./` | (`photo.png`, `Notes/Beta.md`) | `Notes/photo.png` |
| `assets` (file exists there) | (`photo.png`, ...) | `assets/photo 1.png` |
| `Media/New` (missing) | (`photo.png`, ...) | `Media/New/photo.png`, folder created |
| any | (`a#b\|c^d[e]:f.png`, ...) | `.../a b c d[e] f.png` |

### 2.8 Rename / move and link updating — `fileManager.renameFile(file, newPath)`

`vault.rename` only moves the file. `fileManager.renameFile` wraps it with link maintenance (verified: bundle for the
algorithm, live for the outcomes below):

1. Wait until the metadata cache has no pending work, then snapshot **every reference in the vault** (body links,
   embeds, frontmatter links; plus references exposed by per-extension link updaters such as canvas): source file,
   the reference, the file it resolves to first, and the ordered list of all candidate paths it resolves to.
2. Perform the rename (several renames requested while one is in progress are batched into the same pass).
3. For each snapshot entry, resolve the reference again from the source file's current path. The reference is
   **changed only if** it now resolves to nothing or its candidate list differs from the snapshot. New link target
   text = `fileToLinktext(originally resolved file at its new path, source path, omitMdExtension = reference is a
   wikilink)` + the original subpath (`#...`). If that equals the existing link text nothing is written.
4. If at least one reference changes: with `alwaysUpdateLinks` true, apply and show a notice "Updated N links in M
   files"; otherwise ask (Always update / Just once / Do not update; "Always" sets `alwaysUpdateLinks`).
5. Rewrite rules per reference syntax:
   - Wikilink `[[target|alias]]` / `![[...]]`: target replaced; alias and the `!` kept; an escaped pipe `\|` (used
     inside tables) stays escaped. If the old target contained a `/` and the alias equals the old target's base name,
     the alias is updated to the new base name.
   - Markdown link `[text](url)`: url replaced using the link encoder of 3.5 (or wrapped in `<...>` if the original
     was); `text` is updated only when it was exactly the old file's name (without `.md`) or its old path without
     `.md`.
   - Frontmatter links are rewritten in place in the YAML.

Because step 3 regenerates text with the **current** `newLinkFormat`, links written in another style get converted
when (and only when) they are touched.

Observed with `newLinkFormat: shortest`, wikilinks, `alwaysUpdateLinks: true` (verified: live):

| Operation | Link before | Link after |
|---|---|---|
| rename `A/Target.md` -> `A/Renamed.md` (a `B/Target.md` also exists) | `[[A/Target]]` | `[[Renamed]]` |
| same | `[[Target]]` in `A/Source.md` (resolved to `A/Target.md`) | `[[Renamed]]` |
| same | `[[Target]]` in `Home.md` (resolved to `B/Target.md`) | unchanged |
| same | `[[Target.md]]` in `Home.md` (resolved to `B/Target.md`; candidate list shrank) | `[[Target]]` |
| move `Notes/Alpha.md` -> `Archive/Alpha.md` | `[[Alpha]]`, `[[Alpha#^blk1]]`, `![[Alpha#Heading Two]]` | unchanged (still resolve) |
| same | `[md alpha](Notes/Alpha.md)` | `[md alpha](Alpha.md)` |
| rename `assets/pic.png` -> `assets/photo.png` | `![[pic.png\|100x50]]` | `![[photo.png\|100x50]]` |

Renaming a folder goes through the same wrapper; each contained file's path changes and the same rule applies
(inferred). Property (frontmatter key) renames and deletes are separate vault-wide operations
(`renameProperty`/`deleteProperty`) that also update `types.json` (verified: bundle).

### 2.9 Delete / trash — `fileManager.trashFile(file)`

- Honours `trashOption`: `system` -> OS trash (if the platform cannot, it silently behaves as `local`); `local` ->
  move into `.trash/` at the vault root; `none` -> permanent delete. Returns `false` for the root folder or when
  the system trash fails. (verified: bundle; `local` verified live)
- `.trash/` layout is **flat**: the item (file or whole folder) is moved to `.trash/<original base name>`, original
  folder structure is not recorded. On a name collision ` 2`, ` 3`, ... is inserted before the extension
  (`Home 2.md`). The folder is created on demand and, starting with a dot, is invisible to the vault. (verified:
  live + bundle)
- `vault.trash(file, system: boolean)` is the lower-level call: try system trash when `system` is true, fall back to
  local. `vault.delete(file, force?)` deletes permanently. (verified: bundle + public typings)
- `promptForDeletion` (UI path) additionally: asks for confirmation when `promptDelete` is on, and after deleting a
  note offers to delete attachments that were linked **only** from it, per `deleteUnlinkedAttachments`. (verified:
  bundle)
- HakDoc on the Pi has no OS trash: treat `system` as `local`, exactly as Obsidian does on platforms without one.
  (inferred)

### 2.10 File recovery snapshots (core plugin `file-recovery`)

Not stored in the vault. IndexedDB database `<appId>-backup` (version 1), one object store `backups` with
auto-increment keys and two non-unique indexes, `path` and `ts`. Record = `{ path: string, ts: number (ms),
data: string (full file text) }`. (verified: live)

Behaviour (verified: bundle; defaults verified live): on modify / create / file-open of an `md`, `canvas` or `base`
file, a snapshot of the full text is stored if the newest snapshot for that path is older than `intervalMinutes`
(default 5) **and** its text differs from the current content; a change arriving inside the interval marks the file
pending and is retried by a once-a-minute pass. An hourly pass deletes snapshots older than `keepDays` (default 7).
`fileManager.storeTextFileBackup(path, data)` forces one. Being
per-browser, HakDoc may instead keep snapshots server-side; nothing in the vault format depends on it. (inferred)

---

## 3. Links

### 3.1 Parsing helpers (public API)

(verified: live outputs)

- `getLinkpath(linktext)`: everything before the first `#` (`"Alpha#Heading Two"` -> `"Alpha"`, `"#x"` -> `""`).
- `parseLinktext(linktext)` -> `{ path, subpath }`: split at the first `#`; `subpath` **includes** the `#`
  (`"Alpha#^blk1"` -> `{path:"Alpha", subpath:"#^blk1"}`; `"Alpha#H#Sub"` -> subpath `"#H#Sub"`; `"#Local"` ->
  `{path:"", subpath:"#Local"}`; no trimming; `|` is not handled here: `"Alpha|alias"` -> path `"Alpha|alias"`).
- The `|` alias split happens earlier, in the Markdown parser: display text = text after the **first** `|`
  (so `[[Alpha|a|b]]` displays `a|b`); a backslash immediately before the pipe (`[[Alpha\|x]]`, table syntax) is
  dropped from the target; the target is trimmed, no-break spaces become spaces, NFC-normalised.
- A link record in the metadata cache: `{ link, original, displayText, position }`. `link` = target including
  subpath, without alias (`"Alpha#Heading Two"`); for Markdown links the URL is percent-decoded
  (`[enc](Notes/Deep/Space%20Name.md)` -> `link: "Notes/Deep/Space Name.md"`); `original` = exact source text
  including brackets and `!`; `displayText` = alias if present, else the target with `#` rendered as ` > `
  (`"Alpha > Heading Two"`).

### 3.2 Resolution — `metadataCache.getFirstLinkpathDest(linkpath, sourcePath)`

`linkpath` must already have its subpath removed (callers use `getLinkpath`). Internally a list of candidates is
produced (`getLinkpathDest`, not in the typings) and the first one is returned, `null` if empty.

Index: a multimap from **lower-cased file name including extension** (`"alpha.md"`, `"pic.png"`) to the files with
that name, covering every file in the vault tree of any extension. (verified: bundle)

Algorithm (verified: bundle; each rule exercised live, see 3.3):

1. If `linkpath` is `""` and `sourcePath` is non-empty: return the source file itself if it exists (same-note links
   `[[#Heading]]`).
2. Let `L = lower(linkpath)`, `name = last segment of L`. If `name` contains a `.`, look `name` up in the index.
   If that finds nothing (or there was no dot), set `L = lower(linkpath + ".md")`, recompute `name`, look up again.
   No candidates -> unresolved. Consequences: `.md` is the only extension that may be omitted; `[[Board]]` does not
   find `Board.canvas`; `[[Note.v2]]` finds `Note.v2.md` (this last example: bundle only, not run live).
3. If `L` has no folder part and there is exactly one candidate, return it.
4. Relative form — `L` starts with `./` or `../` (`./../x` is treated as `../x`): build a full path from the
   lower-cased folder of `sourcePath` (`./` = that folder, each `../` = one level up). If a candidate's lower-cased
   path equals it, return that candidate alone. Otherwise continue with `L` replaced by the built path.
5. Remove one leading `/` from `L`. If a candidate's lower-cased full path equals `L`, return it alone
   (vault-absolute match).
6. If the original `linkpath` started with `/`, stop: unresolved.
7. Suffix match: keep candidates whose lower-cased path **ends with** `L` (plain string suffix — there is no check
   that the match starts at a folder boundary, so `er/Leaf` matches `Notes/Deep/Deeper/Leaf.md`). Split them into
   group 1 = path **starts with** the lower-cased folder of `sourcePath` (plain string prefix; a root-level source
   has an empty folder, so everything is in group 1) and group 2 = the rest. Sort each group by full path length,
   shortest first, keeping the existing order for equal lengths. Result = group 1 followed by group 2.

Notes:

- Aliases (`aliases:` frontmatter) are **not** consulted: `[[Alfa]]` does not resolve to a note whose alias is
  `Alfa`. Alias-based links only work because autocomplete inserts `[[Alpha|Alfa]]`. (verified: live)
- Order among equal-length candidates is the order files entered the index (vault enumeration at startup, then
  creation order) — effectively unspecified. Observed: from a root note, `[[Target]]` with `A/Target.md` and
  `B/Target.md` resolved to `B/Target.md`. HakDoc should use a documented deterministic tie-break (suggest: index
  insertion order with the server enumerating directories in a fixed order) and tests must not depend on Obsidian's.
  (verified: live for the observation; recommendation inferred)
- `sourcePath` need not exist; only its folder string is used. (verified: live)
- "Same folder" preference is really "same folder **or any descendant** of the source's folder", and the prefix test
  is a raw string prefix (source folder `A` also prefers `Archive/...`). (verified: bundle)
- Files matched by `userIgnoreFilters` still resolve. (verified: live)

### 3.3 Resolution test vectors

Fixture: `Home.md`, `Notes/Alpha.md`, `Notes/Beta.md`, `A/Target.md`, `B/Target.md`, `A/Source.md`, `B/Source.md`,
`C1/Readme.md`, `C2/readme.md`, `Notes/Deep/Space Name.md`, `Notes/Deep/Deeper/Leaf.md`, `assets/pic.png`,
`assets/doc.pdf`, `Board.canvas`, `data.xyz`, `Templates/T1.md`, and a hidden `.hidden/secret.md`. `Notes/Alpha.md`
has frontmatter `aliases: Alfa`. All rows (verified: live).

| linkpath | sourcePath | Result |
|---|---|---|
| `Alpha`, `alpha`, `ALPHA.MD`, `Alpha.md` | `Home.md` | `Notes/Alpha.md` |
| `Notes/Alpha`, `notes/alpha`, `/Notes/Alpha` | `Home.md` | `Notes/Alpha.md` |
| `/Alpha` | `Home.md` | null |
| `Alfa` (an alias of Alpha) | `Home.md` | null |
| `Target` | `A/Source.md` | `A/Target.md` (then `B/Target.md`) |
| `Target` | `B/Source.md` | `B/Target.md` (then `A/Target.md`) |
| `Target` | `Home.md`, `Notes/Beta.md`, `""` | tie — observed `B/Target.md` |
| `A/Target`, `/A/Target`, `../A/Target`, `./../A/Target` | `B/Source.md` | `A/Target.md` |
| `./Target` | `B/Source.md` | `B/Target.md` |
| `../Target` | `Notes/Deep/Space Name.md` | null |
| `readme` | `C1/x.md` | `C1/Readme.md` |
| `readme` | `C2/x.md` | `C2/readme.md` |
| `C2/readme` | `Home.md` | `C2/readme.md` |
| `pic.png`, `assets/pic.png` | `Home.md` | `assets/pic.png` |
| `pic`, `doc`, `Board`, `data` | `Home.md` | null |
| `doc.pdf` / `Board.canvas` / `data.xyz` | `Home.md` | `assets/doc.pdf` / `Board.canvas` / `data.xyz` |
| `Space Name`, `Leaf`, `Leaf.md`, `Deeper/Leaf`, `Deep/Deeper/Leaf` | `Home.md` | the matching note under `Notes/Deep/` |
| `eep/Deeper/Leaf`, `er/Leaf` | `Home.md` | `Notes/Deep/Deeper/Leaf.md` (suffix quirk) |
| `""` | `Home.md` | `Home.md` |
| `""` | `Nope.md` (missing) | null |
| `Alpha.`, `Notes/`, `Nope` | `Home.md` | null |
| `Alpha#Heading Two` (subpath not stripped) | `Home.md` | null |
| `secret` | `.hidden/x.md` | null (dot-folder content is not indexed) |

### 3.4 `metadataCache.fileToLinktext(file, sourcePath, omitMdExtension = true)`

(verified: bundle + live matrix of 11 files x 4 sources x 3 formats)

Let `full` = the file's vault path, minus `.md` when the file is Markdown and `omitMdExtension` is true.

- `absolute`: `full`.
- `relative`: path of `full` relative to the folder of `sourcePath`, using `../` for each level up; no `./` prefix.
  (`Notes/Alpha.md` from `Notes/Deep/Space Name.md` -> `../Alpha`; from `Home.md` -> `Notes/Alpha`.)
- `shortest` (default): `short` = base name without `.md` (Markdown + omit) or file name with extension (everything
  else). Resolve `short` from `sourcePath` with the 3.2 candidate list; if it yields **exactly one** candidate and
  it is this file, return `short`; otherwise return `full`. So a non-unique name always gets its full vault path,
  even when linking from the same folder (`A/Target.md` from `A/Source.md` -> `A/Target`).

Non-Markdown files always keep their extension (`pic.png`, `Board.canvas`).

### 3.5 `fileManager.generateMarkdownLink(file, sourcePath, subpath?, alias?)`

(verified: bundle + live)

1. `text = fileToLinktext(file, sourcePath, omitMdExtension = !useMarkdownLinks) + (subpath or "")`.
2. If `file.path === sourcePath` and a subpath was given, `text = subpath` (link within the same note).
3. Wikilink mode (`useMarkdownLinks` false): if `alias` equals `text` ignoring case, use the alias's spelling as the
   text and drop the alias. Result `[[text|alias]]` or `[[text]]`.
4. Markdown mode: `url` = `text` with only these characters percent-encoded: space, backslash, and control characters
   U+0000, U+0008, U+000B, U+000C, U+000E-U+001F (so `#`, `^`, `(`, `)` stay literal). Display = `alias`, or the
   file's base name for Markdown files, or empty for other files. Result `[display](url)`.
5. The function never adds the embed `!`; callers prepend it for embeddable non-note files.

| Mode / format | Call (file, source, subpath, alias) | Output |
|---|---|---|
| wiki / shortest | (`Notes/Alpha.md`, `Home.md`) | `[[Alpha]]` |
| wiki / shortest | (`Notes/Alpha.md`, `Home.md`, `#Heading Two`, `Alias X`) | `[[Alpha#Heading Two\|Alias X]]` |
| wiki / shortest | (`Notes/Alpha.md`, `Home.md`, `""`, `alpha`) | `[[alpha]]` |
| wiki / shortest | (`Home.md`, `Home.md`, `#Home`) | `[[#Home]]` |
| wiki / shortest | (`assets/pic.png`, `Home.md`, `""`, `100`) | `[[pic.png\|100]]` |
| wiki / shortest | (`A/Target.md`, any) | `[[A/Target]]` |
| wiki / relative | (`Notes/Alpha.md`, `Notes/Deep/Space Name.md`) | `[[../Alpha]]` |
| wiki / absolute | (`Notes/Alpha.md`, any) | `[[Notes/Alpha]]` |
| md / shortest | (`Notes/Alpha.md`, `Home.md`) | `[Alpha](Alpha.md)` |
| md / shortest | (`Notes/Deep/Space Name.md`, `Home.md`, `#Heading Two`, `Alias X`) | `[Alias X](Space%20Name.md#Heading%20Two)` |
| md / shortest | (`assets/pic.png`, `Home.md`) | `[](pic.png)` |
| md / shortest | (`Home.md`, `Home.md`, `#Home`) | `[Home](#Home)` |
| md / relative | (`A/Target.md`, `Notes/Beta.md`) | `[Target](../A/Target.md)` |

### 3.6 Subpaths — `resolveSubpath(cache, subpath)`

(verified: bundle; live for the cases marked)

Split the subpath on `#`, drop empty parts.

- One part starting with `^`: block id, compared case-insensitively against `cache.blocks`. Result
  `{ type: "block", block, list, start, end }` (`list` = the list item carrying that id, else null). (live)
- One part of the form `[^id]`: footnote definition. Result `{ type: "footnote", footnote, start, end }`.
- Otherwise heading path: walk `cache.headings` in document order; part *k* matches the next heading that is deeper
  than the previously matched one and whose text equals the part after **both** sides are normalised (each of
  ``! " # $ % & ( ) * + , . : ; < = > ? @ ^ ` { | } ~ / [ ] \`` and line breaks -> space, whitespace collapsed,
  trimmed, lower-cased). A single part therefore matches the first heading with that text at any level; `#A#B` needs
  `B` below `A`. Result `{ type: "heading", current, next, start, end }` where `next` = first later heading whose
  level is <= the matched one, and `end` is `null` when the section runs to the end of the file. (live: `#heading
  two` matched `## Heading Two`; `#Heading Two#Sub Heading` matched the nested heading; unknown -> null)
- When Obsidian itself writes a heading link it sanitises the heading text: each of `: # | ^ \`, line breaks, `%%`,
  `[[`, `]]` becomes a space, whitespace collapsed. (bundle)

### 3.7 Embed parameters

(verified: live rendering unless noted)

`![[target|params]]` renders `<span class="internal-embed ..." src="<target incl. subpath>" alt="...">`:

- **Size**: if the text after the **last** `|` is `N` or `NxM` (digits only, surrounding spaces allowed) it becomes
  `width="N"` and `height="M"` attributes on the span and the `<img>`; it is not used as alt text. `80px` or any
  other string is not a size. `0x40` yields width 0 / height 40 verbatim. Works for the Markdown form too:
  `![alt|64](path)`, `![alt|64x32](path)`.
- **Alt text**: the remaining alias text if any (`![[p.png|cap|120]]` -> alt `cap`, width 120), else the target.
- **Note embeds**: subpath selects a heading section or block (`![[Alpha#Heading Two]]`, `![[Alpha#^blk1]]`), resolved
  with 3.6; classes `markdown-embed inline-embed`.
- **PDF**: the subpath is parsed as URL query parameters (bundle): `page=<n>` (1-based), `height=<px>` (embed height),
  `offset=<x>,<y>,<zoom>`, `selection=<4 ints>`, `annotation=<id>`; e.g. `![[doc.pdf#page=2&height=300]]`. Without
  `page`, the whole subpath is treated as a named destination.
- Embed kind by extension: image / audio / video / pdf / canvas / base / md, same lists as 2.2.

### 3.8 `resolvedLinks` and `unresolvedLinks`

(verified: live; types from public typings: `Record<string, Record<string, number>>`)

- `resolvedLinks[sourcePath][destPath] = count`. Keys are full vault paths. Counts include body links and embeds
  (verified: live) and, presumably, frontmatter links (inferred — the fixture had none); all link spellings that resolve to the same file add up (`[[readme]]`, `[[Readme]]`,
  `[[README]]` -> one entry with 3). Subpaths are ignored for counting.
- `unresolvedLinks[sourcePath][linkpath] = count`, where `linkpath` is the target **as written**, subpath removed,
  case preserved, no extension added (`[[Nope]]` + `[[Nope#x|alias]]` -> `{"Nope": 2}`).
- Every Markdown file (and every file type with a link updater, e.g. `.canvas`) has an entry in **both** maps even
  when empty (`{}`); attachments have none.
- Maintained incrementally: a file's entries are recomputed after its metadata changes (event `resolve` per file,
  `resolved` when the queue drains); creations/deletions/renames re-queue affected sources. (bundle + public typings)
- `metadataCache.getBacklinksForFile(file)` is derived by scanning all references and resolving each (not from a
  reverse index). (bundle)

---

## 4. Metadata cache persistence (IndexedDB)

(verified: live store dump + bundle)

Database `<appId>-cache`, version 19 in 1.15.1. Two object stores, both with out-of-line keys, no indexes:

| Store | Key | Value |
|---|---|---|
| `file` | vault path (string) | `{ mtime: number, size: number, hash: string }` for **every** file in the tree (all extensions) |
| `metadata` | `hash` (string) | compact `CachedMetadata` of a Markdown file |

- `hash` is the lower-case hex SHA-256 of the file's content (verified: the hash stored live for a file containing
  the single byte `x` equals `shasum -a 256` of `x`). Two files with identical content share one `metadata` record.
- Compact form: the same arrays as the runtime `CachedMetadata` (`links`, `embeds`, `tags`, `headings`, `sections`,
  `listItems`, `footnotes`, `blocks`, `frontmatter`, `frontmatterLinks`) but each `position` object is stored as
  `pos: [startLine, startCol, startOffset, endLine, endCol, endOffset]` and `frontmatterPosition` as
  `frontmatterPos` in the same 6-number form, plus a schema field `v` (currently `1`). On load they are expanded back;
  records with an older `v` are upgraded in place.
- Runtime shape reminders (live): `listItems[i] = { position, parent, task?, id? }` where `parent` is the line number
  of the parent item or a negative number (minus the list's first line) for top-level items; `task` is the single
  status character (`" "`, `"x"`); `blocks` is a map keyed by block id; `sections[i] = { type, position, id? }` with
  types such as `yaml`, `heading`, `paragraph`, `list`, `callout`, `code`, `footnoteDefinition`.
- Startup (bundle): load both stores; drop `file` entries whose path no longer exists; for each existing file,
  re-parse when there is no `file` entry, no `metadata` for its hash, or `mtime`/`size` differ from the entry;
  otherwise reuse and only queue link resolution. Unreferenced `metadata` records are garbage-collected
  periodically (about every 10 minutes).
- Schema upgrade = delete and recreate both stores (cache is disposable). If opening fails with a version error the
  database is deleted and recreated.
- `metadataCache.getFileInfo(path)` returns the `file` record; `getCache(path)` returns `{}` for non-Markdown files
  that are in the tree, `null` for unknown paths. (live + bundle)
- Parsing runs in a Web Worker; `metadataCache.on("changed", (file, data, cache))` fires per parsed file.

HakDoc may use the same two-store design. `mtime`/`size` must be the **server's** values as delivered by the file
API so that all clients agree. (inferred)

Other IndexedDB databases created per vault (live): `<appId>-backup` (2.10), `<appId>-sync` (store `data`; Obsidian
Sync, unused by HakDoc), `<appId>-webview` (stores `icons`, `history`; only with the Web viewer core plugin).

---

## 5. Community registry and installation

All registry data is public in `github.com/obsidianmd/obsidian-releases`. The app reads raw files at
`https://raw.githubusercontent.com/<owner>/<repo>/HEAD/<path>` and release assets at
`https://github.com/<owner>/<repo>/releases/download/<tag>/<file>`. (verified: bundle; URL templates confirmed with
plain HTTP 200 checks)

### 5.1 Registry files (repo `obsidianmd/obsidian-releases`, branch `HEAD`)

| File | Shape | Notes (counts at time of writing) |
|---|---|---|
| `community-plugins.json` | `Array<{ id, name, author, description, repo }>` — all strings, `repo` = `owner/name` | ~12 000 entries. The app caches it for 5 minutes |
| `community-plugin-stats.json` | `{ [pluginId]: { downloads: number, updated: number (ms epoch), [releaseTag]: number } }` | Per-release download counts are keyed by the release **tag** (usually the version; may be any string). Used for sorting by popularity/updated only |
| `community-css-themes.json` | `Array<{ name, author, repo, screenshot, modes: ("dark" \| "light")[], legacy?: true }>` | ~1 150 entries; `screenshot` is a path inside the theme repo; identified by `name` |
| `community-plugin-deprecation.json` | `{ [pluginId]: string[] }` | Versions that must not be enabled |
| `desktop-releases.json` | `{ minimumVersion, latestVersion, downloadUrl, hash, signature, beta: { same five keys } }` | App self-update only; HakDoc may read `latestVersion` to decide which app version to **report** to plugins |
| `community-plugins-removed.json` / `community-css-themes-removed.json` | `Array<{ id \| name, name?, reason, issue? }>` | Not read by the app; useful for a "removed" warning |

Theme download counts come from a different endpoint, `https://releases.obsidian.md/stats/theme` ->
`{ [themeName]: { id, download } }`; the app also POSTs to `.../stats/theme/<name>/download` once per device per
theme. HakDoc must **not** send that POST (no outbound telemetry). (verified: bundle)

If a GitHub request fails with anything other than 404, the app retries through
`https://releases.obsidian.md/proxy?url=<original url>`. Optional for HakDoc. (verified: bundle)

### 5.2 Plugin install flow

(verified: bundle; not executed live)

1. Find the registry entry by `id` -> `repo`.
2. Fetch `manifest.json` from the repo at `HEAD` (repo root). Reject if it has no `id` or the `id` differs from the
   registry id.
3. Resolve the version to install (5.3). If none -> "no compatible version".
4. Download from the release tagged with exactly that version string (no `v` prefix):
   `manifest.json` (required), `main.js` (required), `styles.css` (optional: any HTTP error status means "no
   stylesheet"; only a non-HTTP failure such as a network error aborts).
5. Validate the **release** manifest: parse, `id` must equal the requested id, structural validity as in 1.9.
6. Write into `plugins/<id>/` (or the plugin's existing folder if already installed under another folder name),
   creating `plugins/` and the folder if needed, in this order: `main.js`, `styles.css` (written, or deleted if the
   release has none), `manifest.json` last. `data.json` is never touched, except the stale-file backup in 1.9.
   `main.js` is stored with any inline base64 source-map comment removed and the `/* nosourcemap */` marker appended.
7. Reload the manifest into the in-memory list; if the plugin is currently enabled, disable and re-enable it
   (hot update). Installing does **not** enable a new plugin; that is a separate action which appends the id to
   `community-plugins.json`.

Note that `manifest.json` at `HEAD` is used only for discovery/version choice; the files on disk come from the
release. Betas or plugins not in the registry are installed by the same three-file convention from any repo (this is
what BRAT does).

### 5.3 Version resolution (shared by plugins and themes)

Inputs: repo, the `HEAD` manifest, the running app version `V`. (verified: bundle)

- If the manifest has no `minAppVersion`, or `V >= minAppVersion`: use `manifest.version`.
- Otherwise fetch `versions.json` from the repo at `HEAD`: an object `{ [pluginVersion]: minAppVersion }`. Choose the
  **highest** plugin version whose required app version is `<= V`. If the file is missing/unreadable or nothing
  qualifies -> no compatible version.
- Version comparison is numeric per dot-separated component; an unparsable right-hand side counts as "not newer".

HakDoc must decide what `V` is. Reporting a recent real Obsidian version (e.g. the `latestVersion` from
`desktop-releases.json`, and the same value as `apiVersion`) keeps current plugin releases installable. (inferred)

### 5.4 Updates and deprecations

- **Check for updates** (manual button, or automatic when the per-device switch is on and the last check is older
  than 3 days, triggered on window focus): for every registry entry that is installed locally, fetch its `HEAD`
  manifest, resolve the version (5.3), and offer an update when the resolved version is newer than the installed
  `manifest.version`. Applying an update = the install flow again. (verified: bundle)
- **Deprecation**: at startup and every 12 hours, if any plugin is loaded, fetch
  `community-plugin-deprecation.json`; any enabled plugin whose exact installed version is listed is disabled,
  removed from `community-plugins.json`, and a persistent notice is shown. Enabling a listed version is refused.
  (verified: bundle)
- Startup hang guard: if a plugin's load takes more than 3 seconds, the UI offers to disable it. (verified: bundle)

### 5.5 Theme install flow

(verified: bundle; not executed live)

1. Registry entry by `name` -> `repo`. Fetch `manifest.json` at `HEAD`; resolve the version (5.3).
2. Download `manifest.json` and `theme.css` from the release tagged with that version. If the release assets 404,
   fall back to the same two files at repo `HEAD`.
3. Reject if the manifest's `name` differs from the registry name.
4. Write `themes/<name>/manifest.json` and `themes/<name>/theme.css`; delete a legacy `themes/<name>.css`.
5. "Install and use" additionally sets `cssTheme` to the name.

Legacy themes — the trigger is **no readable `manifest.json` at repo `HEAD`**; the registry's `legacy` flag is
informational (no reference to it was found in the bundle): download `obsidian.css` from repo `HEAD`, store
it as `themes/<name>/theme.css`, and synthesise a manifest `{ name, version: "0.0.0", minAppVersion: "0.16.0",
author }` (written with 4-space indentation). Update check for those = byte comparison of the downloaded CSS with the
local file. Uninstall = delete the folder (and legacy file); if it was active, `cssTheme` is reset to `""`.

### 5.6 Where this runs in HakDoc

The browser cannot fetch GitHub release assets cross-origin reliably, so the server performs 5.2-5.5 and writes into
the vault; the client only triggers it and reloads manifests. The server should enforce the id/name checks above
(they are the path-traversal guard: an id must match `^[a-zA-Z0-9._-]+$` and a theme name may not contain a path
separator or `..`). (inferred)

### 5.7 `obsidian://` protocol actions

URL forms (verified: bundle, main + renderer):

- `obsidian://<action>?<key>=<value>&...` — keys and values are percent-decoded; a key without `=` gets the string
  `"true"`; a `#fragment` is exposed as `hash`. The handler receives `{ action, ...params }`.
- `obsidian://vault/<vault>/<file path>` — shorthand for `open` (each segment percent-decoded).
- `obsidian:///absolute/os/path` — shorthand for `open` with `path`.
- Vault selection (desktop main process): `path` (absolute OS path; the vault containing it is chosen and `file` is
  derived), else `vault` (vault id, or the vault folder name compared case-insensitively), else the most recently
  used vault.

Actions registered in 1.15.1 (verified: live handler list + bundle):

| Action | Parameters | Behaviour |
|---|---|---|
| `open` | `vault`, `file` (link-style path, extension optional, may end in `#heading` / `#^block`), `path`, `paneType` (`tab` \| `split` \| `window`) | Resolve `file` with `getFirstLinkpathDest(normalizePath(path part), "")`, open it and scroll to the subpath. `open` with no parameters just focuses the app |
| `new` | `vault`, `name` (name only, placed per new-note rule) or `file` (vault path incl. folders; `..` rejected), `content`, `clipboard`, `append`, `prepend`, `overwrite`, `heading` (target section for append/prepend), `spacing` (`auto` \| `newline` \| `inline`; only with append/prepend/heading), `silent`, `paneType`, `x-success` | Create (or with append/prepend/overwrite: reuse) the note, insert content, open it unless `silent` |
| `search` | `vault`, `query` | Open global search with the query |
| `daily` | `content`, `clipboard`, `append`, `prepend`, `heading`, `spacing`, `silent`, `paneType`, `x-success` | Core plugin `daily-notes`: open/create today's note, optionally insert content |
| `unique` | `content`, `clipboard`, `silent`, `paneType`, `x-success` | Core plugin `zk-prefixer`: create a unique note |
| `show-plugin` | `id` | Open the community plugin browser on that plugin (settings tab if plugins are not enabled) |
| `show-theme` | `name` | Open the theme browser on that theme |
| `show-release-notes` | `version` | |
| `hook-get-address` | `x-success`, `x-error` | Return/copy a Markdown link with the `obsidian://open` URL of the active file |
| `debug-info`, `publish-sites`, `sync-setup`, `vault-setup`, `choose-vault` | - | App/service specific; HakDoc: ignore |

- Plugins add actions with `Plugin.registerObsidianProtocolHandler(action, handler)`; registering an action that
  already exists throws. An unknown action shows a notice. (verified: bundle + public typings)
- `x-success` / `x-error` callbacks are honoured only when the per-device flag `uri-callbacks` is set; the callback
  URL gets `name`, `url` (and `file` on desktop) appended; `file:` callback URLs are refused. (verified: bundle)
- URL the app generates for a file: `obsidian://open?vault=<encodeURIComponent(vault name)>&file=<encodeURIComponent(path
  without .md)>`. Share link for a plugin: `obsidian://show-plugin?id=<id>`. (verified: bundle)
- HakDoc cannot be the OS handler for `obsidian://`. It should (a) intercept clicks on `obsidian://` links inside
  rendered notes/plugin UI and dispatch them to the same handler table, and (b) accept the same query on its own URL
  (e.g. `https://<host>/?action=open&file=...`) so plugins that build links from `app.getObsidianUrl`-style URLs still
  have a working equivalent. (inferred)

---

## 6. Daily notes, templates, unique notes

Community plugins (Calendar, Periodic Notes, Templater, Tasks, ...) are understood to read these settings either
through `app.internalPlugins.getPluginById("<id>").instance.options` or by reading the JSON file through the
adapter, so the key names act as a de-facto API (inferred from common plugin practice, e.g. the widely used
`obsidian-daily-notes-interface` helper; not checked against each plugin here). Requirement on the plugin-loader /
API spec: `app.internalPlugins` must expose `getPluginById(id)` and `getEnabledPluginById(id)` returning objects
with `enabled` and `instance.options` (the parsed file content, `{}` when the file is absent) for at least
`daily-notes`, `templates` and `zk-prefixer`, and `plugins` keyed by id.

### 6.1 `daily-notes.json`

| Key | Type | Default when absent/empty | Meaning |
|---|---|---|---|
| `format` | string | `YYYY-MM-DD` | Moment.js format producing the note **path relative to `folder`, without `.md`**. May contain `/` to create subfolders (`YYYY/MM/YYYY-MM-DD`). UI presets: `YYYY-MM-DD`, `YYYY.MM.DD`, `YYYY/MM/DD`, `YYYY/MM/YYYY-MM-DD` |
| `folder` | string | (none) -> the Markdown new-note location (2.6) | Vault folder; **must already exist** or creation fails with a notice |
| `template` | string | (none) | Vault path of the template note; `.md` is appended when the path has no extension |
| `autorun` | bool | - | Legacy "open on startup"; migrated to `openBehavior: "daily"` and removed |

Creation (verified: live + bundle): `name = moment().format(format).trim()`; path = `<folder>/<name>.md`; an existing
file is found case-insensitively; otherwise missing intermediate folders are created and the file is created with the
template content after variable substitution (6.4) where `{{title}}` = the **whole formatted name including any
folder part** (observed: format `YYYY/MM/YYYY-MM-DD` -> title `2026/03/2026-03-05`). The file opens in source mode.
Previous/next daily note = scan the folder recursively and parse each relative path (without `.md`) strictly with
`format`. (verified: bundle)

### 6.2 `templates.json`

| Key | Type | Default | Meaning |
|---|---|---|---|
| `folder` | string | (none; feature unusable until set) | Template folder; all `.md` files under it recursively are offered, sorted by path. The vault root is rejected |
| `dateFormat` | string | `YYYY-MM-DD` | Format for `{{date}}` and "Insert current date" |
| `timeFormat` | string | `HH:mm` | Format for `{{time}}` and "Insert current time" |

Insert template (verified: bundle): substitute variables with `{{title}}` = base name of the active file; if the
cursor is at the very start of the document insert the whole text, otherwise insert the template body at the cursor
and **merge** the template's frontmatter into the note's properties instead of pasting a second YAML block (exact
merge precedence for conflicting keys not examined — inferred to match the `obsidian://new` append merge: lists are
concatenated and de-duplicated, nested objects merged, other values overwritten by the template unless it is null).

### 6.3 `zk-prefixer.json` (Unique note creator)

| Key | Type | Default | Meaning |
|---|---|---|---|
| `format` | string | `YYYYMMDDHHmm` | Moment.js format for the note name |
| `folder` | string | (none) -> new-note location | Must exist |
| `template` | string | (none) | As for daily notes |

Uniqueness (verified: live + bundle): if any file **name** in the vault starts with the generated name, the timestamp
is advanced by the smallest unit the format can express (minute, hour, day, week, month, year) until no file name
starts with it (observed: second note in the same minute got the next minute). `{{title}}` = the generated name.

### 6.4 Template variables

(verified: bundle + live output)

- `{{title}}` — replaced first, case-insensitively, everywhere.
- `{{date}}`, `{{time}}` — the **current** moment (not the note's date) formatted with the configured/default formats
  (`YYYY-MM-DD`, `HH:mm`). Daily notes and unique notes do **not** use the formats from `templates.json`; they always
  use these defaults.
- `{{date:FORMAT}}`, `{{time:FORMAT}}` — current moment with an inline Moment.js format; `date` and `time` are
  interchangeable here (`{{date:HH}}` works).
- Matching is case-insensitive (`{{DATE}}`); no other variables exist in core. Unknown `{{...}}` text is left as is
  (Templater's `<% %>` syntax is separate and handled by that plugin).
- All formats are Moment.js tokens; `window.moment` must be the real library with the user's locale applied.

Live check: template `Template: {{title}} {{date}} {{time}} {{date:YYYY}} {{time:HH}}` produced
`Template: 2026/03/2026-03-05 2026-12-23 00:21 2026 00` for a daily note created for 2026-03-05 at 00:21 on
2026-12-23.

---

## 7. Not verified / open points

- The community plugin and theme **install** was not run on the live instance; section 5.2-5.5 rests on bundle
  reading and HTTP status checks of the URL templates for one plugin and one theme.
- Windows and Android file-name rules, system-trash behaviour, and the `canvas.json`, `backlink.json`,
  `webviewer.json` shapes are from the bundle only.
- File-explorer filtering of unsupported extensions was not observed in the DOM (sidebar was collapsed); taken from
  the bundle and public help.
- The tie-break among equal-length link candidates is implementation order in Obsidian; HakDoc cannot reproduce it
  exactly across devices and should document its own.
- `workspace-mobile.json` was captured through desktop "emulate mobile" (tablet form factor); the phone layout may
  add fields.
- Sync/Publish files and the Bases (`.base`) file format are out of scope here.
