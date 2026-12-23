# Client architecture

How the browser client is put together, who owns which part, and the seams
between the parts. Read this before writing client code.

Related: [design summary](2026-12-22-hakdoc-v2-design.md) (Turkish),
[server API](server-api.md), compatibility specs in [compat/](compat/).

## Principles

1. **The official typings are the contract.** `node_modules/obsidian/obsidian.d.ts`
   (MIT) defines every public class, method and type. Our classes declare
   `implements O.X` against it (`import type * as O from 'obsidian'`), so the
   compiler tells us when we drift. Runtime export names must match exactly;
   `web/src/obsidian/export-parity.test.ts` enforces that.
2. **Undocumented internals follow observed behaviour.** Plugins also reach for
   members that are not in the typings (`app.plugins`, `app.commands`,
   `app.setting`, `vault.getConfig`, …). Their shapes are specified in
   [compat/plugin-loader.md](compat/plugin-loader.md) and typed in
   `web/src/obsidian/internal.ts`, which is the source of truth for every seam
   that the public typings do not cover.
3. **Core features are plugins.** The file explorer, search, quick switcher,
   backlinks, outline, daily notes and the rest are built as *internal plugins*
   on the same public API that community plugins use. If a core feature needs
   something the API does not offer, that is a signal to fix the API layer, not
   to reach around it.
4. **No UI framework.** Plugins manipulate our DOM directly with the global DOM
   helpers (`createEl`, `el.createDiv`, `addClass`, …), so the host is written
   the same way: plain TypeScript, `Component` lifecycles, DOM helpers.
5. **One copy of CodeMirror.** `@codemirror/*` and `@lezer/*` are bundled once.
   The plugin loader's `require` hands plugins those same module instances;
   two copies would silently break every editor extension.
6. **Theme contract, own stylesheet.** Class names, DOM nesting and CSS custom
   property *names* follow [compat/dom-and-css.md](compat/dom-and-css.md) so
   community themes and plugin styles apply. Every value and rule is written by
   us. Nothing from Obsidian's bundle (code, CSS, icons) enters this repo.
7. **Mobile-class host, everywhere.** There is no Node and no Electron, so the
   host reports the profile of a mobile-capable host on every device, the Mac
   included: `Platform.isMobile` and `isMobileApp` are true, `isDesktop` and
   `isDesktopApp` are false, `window.require`, `process`, `Buffer` and
   `electron` are undefined, and `vault.adapter` is not a `FileSystemAdapter`.
   This is not a preference: acceptance plugins gate their Node code on exactly
   these flags (Templater on `Platform.isDesktop`, Copilot on
   `isDesktopApp && !isMobile`) and fail during load otherwise. The layout
   follows the flags so plugin and theme CSS stay consistent with them: wide
   screens are the *tablet* profile (`body.is-mobile.is-tablet`, tab row,
   sidebars as pinned drawers), narrow screens the *phone* profile
   (`body.is-mobile.is-phone`, drawers, bottom navigation). The phone/tablet
   threshold is the observed one: `(min-width: 600px) and (min-height: 600px)`.

## Layout

```
web/src/
  main.ts                 entry: styles, globals, boot
  boot.ts                 start-up sequence (see below)
  server/                 ServerApi (HTTP), ServerEvents (WebSocket)
  obsidian/               the module plugins get from require('obsidian')
    index.ts              re-exports; export names == official runtime exports
    internal.ts           types for undocumented seams (source of truth)
    base/                 globals + DOM extensions, Events, Component, Platform,
                          Keymap/Scope, utilities, request/requestUrl
    icons/                setIcon/addIcon/getIcon (Lucide + our own custom icons)
    ui/                   Modal, suggest modals, Notice, Menu, Setting and its
                          components, tooltips, popovers
    vault/                HttpAdapter (DataAdapter over ServerApi), Vault, TFile,
                          TFolder, FileManager
    metadata/             MetadataCache over the shared parser, IndexedDB cache,
                          link maps, property types
    workspace/            Workspace, splits, tabs, leaves, sidebars, ribbon,
                          status bar, View classes, view registry, layout
                          persistence, mobile drawers
    markdown/             MarkdownRenderer, reading view, post-processors,
                          code-block processors, embeds, callouts, math, mermaid
    editor/               Editor over CodeMirror 6, Markdown mode with
                          HyperMD-compatible token names, live preview,
                          MarkdownView, EditorSuggest
    plugin/               App, Plugin, plugin manager and loader, commands,
                          hotkeys, internal-plugin manager, custom CSS (themes
                          and snippets)
  settings/               settings modal and built-in tabs, community plugin and
                          theme browser
  core/<id>/              internal plugins, one folder each
  agent/                  agent side pane (client half; server half in server/agent/)
  styles/                 tokens.css, base.css, one file per area
shared/                   DOM-free code used by client and server
  markdown/               Obsidian-flavoured Markdown parser, CachedMetadata
                          extraction, link resolution
test/
  fixtures/vault/         sample vault used by tests (our own text)
  integration/            client modules against a real server
  conformance/            headless-browser runs that load real community plugins
```

Imports inside the client use the `@obsidian` alias for our implementation
(`import { Plugin } from '@obsidian'`) and `import type … from 'obsidian'` for
the official types.

## Start-up sequence (`boot.ts`)

The order below is the observed one and plugins depend on it; details and
evidence are in [compat/plugin-loader.md](compat/plugin-loader.md) §4.

1. Install globals and DOM/prototype extensions
   ([compat/globals-and-dom.md](compat/globals-and-dom.md)), including the
   legacy `window.CodeMirror` mode registry. Nothing else may run before this.
2. Create `ServerApi` and `ServerEvents`; start fetching the vault tree and
   the config files in the background (data only, nothing is published yet).
3. Construct `App` and publish it as `window.app`. Load the vault config
   (`app.json` + `appearance.json`) and apply appearance (body classes, theme,
   snippets). Mount the app shell.
4. Enable internal plugins (they register views and commands).
5. Load community plugins listed in `community-plugins.json`, strictly one at
   a time in list order, awaiting each `onload`. **At this point the vault is
   still empty and the workspace has no layout**: `vault.getFiles()` is `[]`,
   `workspace.layoutReady` is false, `rootSplit` is null. Plugins are written
   for this and defer their work to `workspace.onLayoutReady`.
6. Populate the vault from the fetched tree, firing `create` for every file.
7. Start the metadata cache (IndexedDB-backed), then restore the workspace
   layout from `workspace-mobile.json` on every device (HakDoc always presents the
   mobile profile; a desktop `workspace.json` is imported once when no mobile file
   exists and is never written). Leaves of
   an unregistered view type stay as placeholders that keep their state.
8. Fire `layout-ready` and drain `onLayoutReady` callbacks in order. The
   metadata index is complete by then: step 7 waits for its first full pass
   (`resolved`), reading the persisted cache on a warm start and parsing in a
   worker pool on a cold one.

A failure in any one plugin's `onload` disables that plugin, rolls back what it
registered, records the error for the settings screen, and never stops the boot.

## Data flow

- **Reads.** `Vault` holds the file tree in memory (`TFile`/`TFolder`), loaded
  once from `GET /fs/tree`. File content is fetched on demand through the
  adapter; `cachedRead` keeps the last text per path keyed by `mtime`.
- **Writes.** Every write goes through the adapter with `ifMtime` set to the
  `mtime` the client last saw. On `ECONFLICT` the editor keeps the user's text,
  shows a notice, and offers "keep mine / take theirs".
- **Remote changes.** `ServerEvents` delivers `create`/`modify`/`delete`. The
  vault applies them to the tree and fires the public `create`, `modify`,
  `delete` and `rename` events (a `delete` immediately followed by a `create`
  with the same size and mtime is reported as a `rename`). Events whose
  `origin` is this tab's client id were already applied locally and are
  skipped. After a reconnect the vault re-reads the tree and diffs.
- **Metadata.** `MetadataCache` parses Markdown into `CachedMetadata` in a
  Web Worker pool (in the page, in small slices, when a worker cannot start),
  keeps results in IndexedDB keyed by
  path + mtime + size, and maintains `resolvedLinks` / `unresolvedLinks`.
- **Settings.** `.obsidian/*.json` files are read and written through the
  adapter with the exact Obsidian shapes ([compat/vault-format.md](compat/vault-format.md)),
  so the same folder opens in Obsidian.

## Decisions from the compatibility study

- **Declared app version: `1.15.1`** (the release that was observed). It is
  what `apiVersion` / `requireApiVersion` report and what the plugin installer
  compares `minAppVersion` against.
- **Plugin code is evaluated the observed way**: the source becomes the body of
  a `(require, module, exports)` function with a `//# sourceURL=plugin:<id>`
  trailer; the class is `module.exports.default || module.exports`. `require`
  returns our module instances for `obsidian`, the `@codemirror/*` and
  `@lezer/*` ids (deprecated aliases included) and **`undefined`, without
  throwing, for anything else**. The `obsidian` module object is a plain object
  with own properties and no `default` key.
- **Markdown in the editor is a CodeMirror-5-style stream mode named
  `hypermd`**, run through our own variant of `StreamLanguage` that produces
  the composite node names and `cm-*` / `HyperMD-*` classes themes and plugins
  look for ([compat/editor.md](compat/editor.md)). The `@codemirror/language`
  object handed to plugins is the stock module plus the four extra exports the
  host adds (`tokenClassNodeProp`, `lineClassNodeProp`,
  `ignoreSpellcheckToken`, `lineHighlighter`). CodeMirror 5 (the MIT `codemirror`
  package) is bundled for its mode registry and language modes and is exposed
  as `window.CodeMirror`, which Templater needs before its `main.js` runs.
- **One Markdown parser for everything.** `shared/markdown/` holds a DOM-free
  parser whose top-level blocks are both the reading view's sections and the
  metadata cache's `sections`. The server-side agent uses the same parser and
  link resolver.
- **Per-device state** (restricted-mode switch, base font size, the vault's
  app id) lives in `localStorage` under the observed key names, never in the
  vault. The app id is minted once per vault and kept in the server's data dir.
- **Stylesheets are injected as `<style>` elements with their original text**,
  in the observed order (base, plugins, theme, snippets), followed by a
  `css-change` workspace event; Style Settings reads them back from the DOM.
- **Interface identifiers are part of the contract** even when they contain the
  reference app's name: the `obsidian` module id, the `.obsidian` config
  folder, `body.obsidian-app`, `.cm-s-obsidian`, the `obsidian://` scheme. The
  name is not used for branding anywhere.
- **Server-side state** that must not be in the vault (agent sessions and
  snapshots, stored secrets) lives in `HAKDOC_DATA_DIR`.

## Styling

- `styles/tokens.css` defines the custom properties (names from the theme
  contract, values ours) for `.theme-dark` and `.theme-light`.
- Each area owns one stylesheet under `styles/`. `styles/index.ts` imports them
  all in a fixed order: tokens, base, then areas.
- Community themes and snippets are injected after our styles by `customCss`.
- Layout must work from 320 px wide phones to wide desktops. On phones the
  sidebars are drawers and tap targets are at least 44 px.

## Internal plugins

`web/src/core/<id>/index.ts` default-exports an `InternalPluginDefinition`
(typed in `obsidian/internal.ts`): `{ id, name, defaultOn, create }`. They are
discovered with `import.meta.glob`, so adding a core feature never requires
editing a shared file. Ids match Obsidian's core plugin ids (`file-explorer`,
`global-search`, `switcher`, `command-palette`, `backlink`, `outline`,
`tag-pane`, `daily-notes`, `templates`, `bookmarks`, `page-preview`,
`word-count`, `graph`, `properties`, …) so `core-plugins.json` stays
interchangeable and plugins that look them up by id find them.

## Testing

- Unit tests sit next to the code (`*.test.ts`, vitest + happy-dom).
- `npm test` runs server, integration and web projects.
- `npm run typecheck` must stay clean; do not weaken `tsconfig` strictness.
- The conformance suite (`test/conformance/`, Playwright) starts a real server
  on a copy of the fixture vault, installs each acceptance-set plugin, and
  asserts a clean `onload` plus one plugin-specific behaviour.

## Conventions

- TypeScript, ES2022, 2-space indent, single quotes, semicolons.
- Comments and identifiers in English; commit messages in Turkish, conventional
  style (`feat(editor): …`), matching the repository history.
- New dependencies only when they carry real weight; add them to
  `package.json` and say so in the hand-off.
- Raw reverse-engineering evidence stays in `.research/` (git-ignored).

## Decisions after the foundation stage

Settled when the base layer, the shared Markdown parser and the typed seams ([seams.md](seams.md)) were merged.
Where one of these contradicts an earlier sentence in this file or in seams.md, this section wins.

1. **Boot entry.** `web/src/main.ts` calls `installHostGlobals(window)` (`obsidian/base/globals/host.ts`)
   before anything else, then `boot()` from `web/src/boot.ts`. The plugin host owns `boot.ts`,
   `obsidian/plugin/app.ts` and `web/src/compose.ts`.
2. **`isIosApp` / `isAndroidApp` stay `false` on every device.** Plugins use them to reach native
   bridges that do not exist in a browser. The `is-ios` / `is-android` body classes follow the real
   device, so themes still adapt.
3. **Metadata `resolved` follows the observed order.** `metadataCache.initialize()` resolves after
   the first full pass: every note has an entry (from the persisted cache or freshly parsed), links
   are resolved, `resolved` has fired once and `initialized` is `true`, all before the layout loads.
   A warm start reads the persisted cache and is fast; a cold start parses in batches and reports
   progress on the splash. This replaces Decision 5 of seams.md.
4. **Sanitiser tests run under jsdom.** DOMPurify is inert under happy-dom (it returns its input).
   A test that reaches `sanitizeHtml`, `sanitizeHTMLToDom`, `MarkdownRenderer` or MathJax starts with
   `// @vitest-environment jsdom`.
5. **Styles.** All app CSS lives in `web/src/styles/` and is imported once from `main.ts`
   (`styles/index.css`). Component code never injects style text, except CodeMirror's own theme
   extension and the small `node-inserted.css` of the globals.
6. **`moment`** is imported only from `@obsidian` or `@obsidian/base/moment`.
7. **Server-side helpers for the client** (all under `/api`, documented in server-api.md): `GET
   /api/health` reports `appId` and `vaultName`; `/api/secrets` backs `app.secretStorage`. The
   plugin script is fetched as text and evaluated in the page; plugin and theme installation goes
   through `POST /api/request` like any other download.
