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
7. **Honest host.** With no Node or Electron available, the host presents itself
   the way a mobile-capable host does: `Platform.isDesktopApp` is false,
   `window.require` and `process` are absent, and the vault adapter is not a
   `FileSystemAdapter`. Plugins that feature-test correctly then take their
   browser-safe paths. `Platform.isMobile` and `isPhone`/`isTablet` follow the
   actual device.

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
    metadata/             Markdown → CachedMetadata parser, MetadataCache, link
                          resolution, property types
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
test/
  fixtures/vault/         sample vault used by tests (our own text)
  integration/            client modules against a real server
  conformance/            headless-browser runs that load real community plugins
```

Imports inside the client use the `@obsidian` alias for our implementation
(`import { Plugin } from '@obsidian'`) and `import type … from 'obsidian'` for
the official types.

## Start-up sequence (`boot.ts`)

1. Install globals and DOM/prototype extensions ([compat/globals-and-dom.md](compat/globals-and-dom.md)).
   Nothing else may run before this.
2. Create `ServerApi` and `ServerEvents`.
3. Construct `App`. It owns, in construction order: adapter → `vault` →
   `metadataCache` → `fileManager` → `keymap`/`scope` → `workspace` →
   `commands` → `hotkeyManager` → `viewRegistry` → `customCss` →
   `internalPlugins` → `plugins` → `setting`. Publish it as `window.app`.
4. Load the vault tree and the vault config (`.obsidian/app.json`,
   `appearance.json`); apply appearance (body classes, theme, snippets).
5. Mount the app shell into `document.body`.
6. Enable internal plugins (they register views and commands).
7. Restore the workspace layout from `.obsidian/workspace.json`
   (`workspace-mobile.json` on phones); unknown view types become placeholder
   leaves until a plugin registers them.
8. Load and enable community plugins that are listed in
   `community-plugins.json`.
9. Mark the layout ready (`workspace.onLayoutReady` callbacks run) and start
   the metadata index in the background; `metadataCache` fires `resolved` when
   the first full pass ends.

Where [compat/plugin-loader.md](compat/plugin-loader.md) documents a different
ordering detail than this list, the compat doc wins: plugins depend on the
observed order.

A failure in any one plugin's `onload` disables that plugin, records the error
for the settings screen, and never stops the boot.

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
- **Metadata.** `MetadataCache` parses Markdown into `CachedMetadata` in the
  page (chunked so typing stays smooth), keeps results in IndexedDB keyed by
  path + mtime + size, and maintains `resolvedLinks` / `unresolvedLinks`.
- **Settings.** `.obsidian/*.json` files are read and written through the
  adapter with the exact Obsidian shapes ([compat/vault-format.md](compat/vault-format.md)),
  so the same folder opens in Obsidian.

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
