# DOM skeleton and CSS contract (themes, snippets, plugin styles)

Observed on Obsidian 1.15.1 (installer shell 1.12.7, macOS), default theme, default settings.
This document describes structure and names only. HakDoc writes its own stylesheet.

## What implementers must do

1. Build the app shell with exactly the class names, nesting and attributes in sections 3-8. Community CSS selects on
   these names with descendant and child combinators, so a missing wrapper or a renamed modifier silently breaks a theme.
2. Put the state on the same elements as the reference does (section 10): `is-active` on tab headers and tree rows,
   `mod-active` on the focused leaf and its tab group, `is-collapsed` on both `.tree-item` and its `.collapse-icon`,
   `theme-dark`/`theme-light` and the platform/setting flags on `body`.
3. Define every custom property of section 11 on `body` (theme-dependent ones under `.theme-dark` / `.theme-light`,
   not on `:root`; see 11.1 for the few exceptions), with HakDoc's own values, and make HakDoc's own CSS consume them. Themes work almost entirely by
   re-declaring these variables on `body`, `.theme-dark`, `.theme-light`.
4. Inject styles in this head order: base stylesheet, then each enabled plugin's `styles.css`, then the theme, then
   snippets (section 2.2). A different order changes which rule wins at equal specificity.
5. Emit both the old and the new spelling where 1.15 renamed something (section 14): `mod-left-split` and
   `mod-primary-split`, `mod-left` and `mod-primary`, and so on. Minimal 9.1.4 targets the new `primary`/`secondary` names almost exclusively (136 selectors on `mod-primary-split`, none on `mod-left-split`).
6. Implement icons by id (section 12): `lucide-<name>`, bare Lucide names, 152 legacy aliases, 44 app-specific ids
   that need HakDoc's own drawings, and `addIcon` content in a 0-0-100-100 viewBox.
7. Use the phone/tablet switch `(min-width: 600px) and (min-height: 600px)` and the mobile tree of section 9 for the
   PWA on iOS; set `is-mobile` plus `is-phone` or `is-tablet` on `body`.
8. Copy the numbers of section 13 as starting values for HakDoc's own defaults.

## 1. Evidence, method, confidence

| Source | What it gave | Where |
|---|---|---|
| Live isolated instance (own profile + scratch vault, CDP port 9442), app 1.15.1 | DOM trees, body classes, head order, computed variable values, geometry, icon resolution, mobile emulation | `.research/dom/snapshots/*.html` (91 outerHTML dumps), `.research/dom/trees/*.txt` (same states as generated class trees), `.research/dom/screens/*.png` (145 screenshots: desktop / phone / tablet, dark and light, plus Minimal applied) |
| `app.css` parsed with postcss | every custom property declaration with selector and order; selector class inventory | `.research/dom/css-vars.json`, `.research/dom/css-classes.json` |
| `app.js` text search | icon resolver, phone threshold, body class toggles, runtime `setProperty` calls, callout icon lookup | notes in `.research/dom/raw/` |
| Minimal 9.1.4 `theme.css` parsed with postcss | which variables and classes a real theme touches | `css-vars.json` key `minimal`, `css-classes.json` key `minimal` |

Marking used below: **(verified: live)** means read from the running instance; **(verified: css)** / **(verified: js)**
means read from the static bundle; **(inferred)** means deduced and not directly observed.

Limits of the evidence:

- Only macOS was observed. `mod-windows` / `mod-linux` and the Windows title bar buttons are (verified: js/css) only.
- Mobile is `app.emulateMobile(true)` inside desktop Electron with a CDP viewport of 390x844 (phone) and 1024x768
  (tablet). Real iOS/Android may add classes (`is-ios`, `is-android`) that the emulation did not set on `body`.
- The observation window was not frontmost, so `document.visibilityState` was `hidden` and Web Animations did not
  advance by themselves; animations were finished programmatically before each capture. Transitional classes
  (for example `hide-cursor` on `body` while a mobile modal animates) may therefore be over-represented in snapshots.
  For the same reason these snapshot files contain a second, stale match from the previous state (separated by a
  `next match` comment): `phone-dark-08-more-options-menu`, `phone-dark-10-quick-switcher`,
  `phone-dark-11-settings-root`, `phone-dark-13-plugin-modal-notice`, `tablet-dark-13-plugin-modal-notice`.
  (`desktop-dark-menu-plugin-submenu` has two matches on purpose: parent menu and submenu.)
- The settings modal defaults to a separate pop-out window on desktop (config key `settingsPopoutWindow`, default
  true). It was switched off for the captures; the modal subtree is the same in both cases (verified: live).
- Menus default to native OS menus on macOS (config key `nativeMenus`); it was set to `false` to get DOM menus.

Notation for trees: one element per line, indentation is nesting, `div` is omitted, `tag.class.class`,
`[attr]` lists attributes that carry meaning, `{...}` is a comment, `xN` means repeated siblings, `?` marks an element
that is present only in some states. Text content is never shown.

## 2. Document level

### 2.1 Body

`body` carries, in this order when the app starts (verified: live, desktop):

`theme-dark` | `theme-light`, `mod-macos` | `mod-windows` | `mod-linux`, `is-frameless`, `is-hidden-frameless`,
`is-focused` (window has focus), `obsidian-app`, `show-inline-title`, `is-floating-nav`, `auto-full-screen`,
`show-ribbon`, `show-view-header`.

Mobile emulation adds `emulate-mobile`, `is-mobile`, and `is-phone` or `is-tablet` (verified: live).

Other body classes found (verified: js unless noted):

| Class | Meaning |
|---|---|
| `theme-dark` / `theme-light` | colour scheme. Exactly one is present. `app.isDarkMode()` is "body has `theme-dark`". |
| `mod-macos` / `mod-windows` / `mod-linux` | host OS |
| `is-mobile`, `is-phone`, `is-tablet`, `is-ios`, `is-android` | form factor / platform (`is-ios`, `is-android`: css only) |
| `is-frameless`, `is-hidden-frameless`, `is-fullscreen`, `is-maximized`, `is-translucent` | native window chrome. A browser build should leave these off (inferred): they reserve space for traffic lights and make the tab row a drag region. |
| `is-focused` | window focus; themes dim inactive windows with `body:not(.is-focused)`. Used 29 times by Minimal. |
| `show-inline-title`, `show-view-header`, `show-ribbon` | mirror the settings "Inline title", "Show tab title bar", "Show ribbon" |
| `is-floating-nav`, `auto-full-screen`, `is-hidden-nav`, `mod-toolbar-open` | mobile navigation settings/state; the first two are present on desktop too |
| `mod-rtl`, `mod-system-rtl` | text direction |
| `styled-scrollbars` | app draws its own scrollbars (non-macOS) |
| `is-grabbing` | a drag is in progress |
| `hide-cursor` | a modal or sheet is animating (mobile) |
| `is-popout-window`, `is-popout-modal` | secondary window; `is-popout-modal` when the window hosts a modal such as settings |
| `is-screenshotting`, `is-text-garbled`, `in-progress` | internal |

Style Settings and similar plugins add their own classes to `body`; Minimal defines 287 classes that do not exist in
the app (for example `minimal-focus-mode`, `labeled-nav`, `cards`) and expects them on `body` or in note `cssclasses`.
HakDoc must never strip unknown classes from `body` (inferred).

`body` inline style carries settings as custom properties (verified: live): `--zoom-factor`, `--font-text-size`,
`--indent-size`. See 11.2 for the full list of properties the app sets from JavaScript.

`body` direct children (verified: live):

```
body
  .titlebar
  script xN {bundles; irrelevant}
  .app-container
  {transient layers appended to body, each removed when closed:}
  .modal-container ?            {one per open modal, stacked in open order}
  .menu ?                       {one per open menu level; a submenu is a second .menu sibling}
  .suggestion-bg ?              {phone only: backdrop behind a sheet menu}
  .suggestion-container ?       {editor / input suggestions}
  .popover.hover-popover ?
  .tooltip ?
  .notice-container ?
  .mobile-tab-switcher ?        {phone}
```

### 2.2 Head order (verified: live, with one plugin, Minimal and one snippet enabled)

```
head
  style                         {CodeMirror's generated rules; inserted first}
  meta, title
  link[rel=stylesheet]          {base app stylesheet}
  style[type="text/css"] xN     {one per enabled plugin: its styles.css; order among several plugins not observed}
  style[type="text/css"]        {the active community theme; empty element when no theme}
  style[type="text/css"] xN     {one per enabled snippet}
  style#MJX-* xN                {MathJax}
```

Consequences: a theme overrides plugin CSS at equal specificity; a snippet overrides the theme. Plugin `<style>`
elements are inserted before the theme element, not appended at the end of `head`. Style elements carry no id or data
attribute, so nothing can select them (verified: live).

## 3. App shell (desktop)

Source: `desktop-dark-workspace`, `-split-left`, `-split-root`, `-split-right`, `-sidebars-collapsed`,
`-layout-splits-pinned`, `-layout-stacked-tabs` (verified: live).

```
.app-container                                  {also .mod-starting / .mod-loading while booting (css)}
  .horizontal-main-container
    .workspace                                  {+ .is-left-sidedock-open.is-primary-sidedock-open and/or
                                                   .is-right-sidedock-open.is-secondary-sidedock-open}
      .workspace-ribbon.side-dock-ribbon.mod-primary          {left ribbon, 3.1}
      .workspace-split.mod-horizontal.mod-sidedock.mod-primary-split.mod-left-split   {left sidebar, 3.2}
      .workspace-split.mod-vertical.mod-root                  {main area, 3.3}
      .workspace-split.mod-horizontal.mod-sidedock.mod-secondary-split.mod-right-split {right sidebar}
      .workspace-ribbon.side-dock-ribbon.mod-secondary        {right ribbon: empty, kept for layout}
  .status-bar                                   {3.5; sibling of .horizontal-main-container}
```

### 3.0 Title bar

```
.titlebar
  .titlebar-inner
    .titlebar-text                              {"<view title> - <vault> - <app> <version>"}
    .titlebar-button-container.mod-left
    .titlebar-button-container.mod-right
      .titlebar-button.mod-minimize ? / .mod-maximize ? / .mod-close ? / .mod-logo ?   {Windows/Linux only (js)}
```

With the default hidden frame on macOS the title bar has zero size and the top tab row doubles as the window drag
area (verified: live). In a browser HakDoc can keep the element empty; Minimal has 20 selectors containing `titlebar`.

### 3.1 Ribbon

```
.workspace-ribbon.side-dock-ribbon.mod-primary          {+ .is-collapsed while the left sidebar is collapsed;
                                                           hidden completely when body lacks .show-ribbon}
  .side-dock-actions
    .clickable-icon.side-dock-ribbon-action xN  [aria-label] [data-tooltip-position="right"] [data-tooltip-delay="300"]
      svg.svg-icon.<icon-id>
  .side-dock-settings                           {empty in 1.15: help/settings moved to the vault profile, 3.2}
```

`Plugin.addRibbonIcon(icon, title, cb)` appends one `.clickable-icon.side-dock-ribbon-action` as the last child of
`.side-dock-actions`, with `aria-label=title`, `data-tooltip-position="right"`, `data-tooltip-delay="300"` and the
icon `svg` as its only child, and returns that element (verified: live with a probe plugin).

### 3.2 Sidebars (side docks) and toggles

```
.workspace-split.mod-horizontal.mod-sidedock.mod-primary-split.mod-left-split   [style: width]
                                                {+ .is-sidedock-collapsed when collapsed; width animates to 0}
  hr.workspace-leaf-resize-handle.tappable [data-ignore-swipe]
  .workspace-sidedock-vault-profile             {left dock only. First in DOM, drawn at the bottom}
    .workspace-drawer-vault-switcher [aria-label] {+ .has-active-menu while its menu is open}
      .workspace-drawer-vault-switcher-icon > svg
      .workspace-drawer-vault-name
    .workspace-drawer-vault-actions
      span.clickable-icon x2                    {help, settings}
  .workspace-sidedock-empty-state               {display:none unless the dock has no tabs}
    p.u-muted
  .workspace-tabs.mod-top.mod-top-left-space    {tab group, 3.3. Right dock: .mod-top-right-space}
    ...
```

Sidebar toggle buttons (verified: live):

```
.sidebar-toggle-button.mod-primary.mod-left [aria-label]      {right: .mod-secondary.mod-right}
  .clickable-icon > svg.svg-icon.sidebar-toggle-button-icon
```

- One lives as the last child of the sidebar's own top `.workspace-tab-header-container`.
- A second copy lives in the root split, in the `.workspace-tab-header-container` of the tab group that has
  `mod-top-left-space` (left) or `mod-top-right-space` (right). CSS shows whichever one applies to the collapsed
  state. `app.workspace.leftSidebarToggleButtonEl` / `rightSidebarToggleButtonEl` point at the root-split copy.
- The icon's two inner shapes have classes `sidebar-toggle-icon-outer` and `sidebar-toggle-icon-inner`; the inner
  bar's width is driven by `--sidebar-left-toggle-inner-width[-open]` (verified: css).

Sidebar tab headers are icon-only: the title element exists but is hidden through `--sidebar-tab-text-display`.

### 3.3 Splits, tab groups, tab headers

```
.workspace-split.mod-vertical | .mod-horizontal {mod-vertical: children side by side; mod-horizontal: stacked rows.
                                                 Root additionally has .mod-root. Splits nest.}
  hr.workspace-leaf-resize-handle.tappable
  .workspace-tabs                               {one tab group}
                                                {+ .mod-active: contains the active leaf
                                                 + .mod-top: touches the top edge of the window
                                                 + .mod-top-left-space / .mod-top-right-space: top-left/right-most group
                                                 + .mod-stacked: stacked (sliding) tabs}
    hr.workspace-leaf-resize-handle.tappable
    .workspace-tab-header-container
      .workspace-tab-header-container-inner [style: --animation-dur]
        .workspace-tab-header.tappable xN  [draggable="true"] [aria-label=<title>] [data-type=<view type>]
                                           [data-tooltip-delay="300"]
                                                {+ .is-active: the visible tab of this group
                                                 + .mod-active: is-active AND its group is the active group
                                                 + .has-active-menu, .is-highlighted, .is-before-active (css)}
          .workspace-tab-header-inner
            .workspace-tab-header-inner-icon > svg.svg-icon.<view icon>
            .workspace-tab-header-inner-title
            .workspace-tab-header-status-container
              .workspace-tab-header-status-icon.mod-pinned ? [aria-label]     {+ .mod-linked for linked panes (css)}
            .workspace-tab-header-inner-close-button [aria-label] > svg
      .workspace-tab-header-new-tab > span.clickable-icon [aria-label] > svg
      .workspace-tab-header-spacer
      .workspace-tab-header-tab-list > span.clickable-icon > svg
      .sidebar-toggle-button ?                  {see 3.2}
    .workspace-tab-container
      .workspace-leaf xN                        {3.4; inactive tabs: style display:none}
```

Stacked tabs (`.workspace-tabs.mod-stacked`, verified: live): `.workspace-tab-header-container-inner` is empty and
each `.workspace-tab-header` moves into `.workspace-tab-container`, immediately before its `.workspace-leaf`, with
inline `left`/`right`; leaves get inline `left`, `min-width`, `max-width` and `.is-hidden` when scrolled out.

Attribute values for `data-type` seen: `markdown`, `empty`, `file-explorer`, `search`, `bookmarks`, `backlink`,
`outgoing-link`, `tag`, `all-properties`, `file-properties`, `outline`. Registered but not opened: `image`, `audio`,
`video`, `pdf`, `graph`, `localgraph`, `canvas`, `bases`, `sync`, `release-notes`. A plugin view uses its own
`getViewType()` string here and on `.workspace-leaf-content` (inferred from the built-ins).

Drag and drop helpers named in the base CSS (verified: css, not captured): `.workspace-drop-overlay`,
`.workspace-fake-target-overlay` (+ `.is-in-sidebar`), `.drag-ghost` (`-self`, `-icon`, `-action`, `-hidden`),
`.drag-reorder-ghost`.

### 3.4 Leaf, view header, view content

```
.workspace-leaf                                 {+ .mod-active: the one active leaf of the window
                                                 + .is-highlighted (css)}
  hr.workspace-leaf-resize-handle.tappable
  .workspace-leaf-content [data-type=<view type>] [data-mode="source"|"preview" on markdown]
    .view-header                                {hidden when body lacks .show-view-header; display:none in sidebars (verified: live)}
      .view-header-left
        .view-header-nav-buttons
          button.clickable-icon x2 [aria-label] [aria-disabled="true" when unavailable]   {back, forward}
      .view-header-title-container.mod-fade     {+ .mod-at-start / .mod-at-end: scroll-fade state}
        .view-header-title-parent
          span.view-header-breadcrumb xN [draggable="true"] {one per parent folder; + .has-active-menu}
          span.view-header-breadcrumb-separator xN
        .view-header-title [contenteditable="true" for files] [tabindex="-1"]
      .view-actions.mod-raised
        button.clickable-icon.view-action xN [aria-label]     {ItemView.addAction(icon, title, cb) inserts its button
                                                               as the FIRST child and returns it (verified: live)}
          {built-ins seen: .mod-bookmark (+ .mod-bookmarked.mod-filled), reading/editing toggle, "More options"}
    .view-content                               {ItemView.contentEl}
```

`ItemView.containerEl` is `.workspace-leaf-content`. For a plain `ItemView` (markdown, empty, backlinks, outgoing
links, file properties) `containerEl.children[0]` is `.view-header` and `containerEl.children[1]` is `.view-content`
(= `contentEl`). Many plugins index `children[1]` directly, so HakDoc must not insert anything before those two for
plugin views (verified: live for the order; the plugin habit is common knowledge, not measured here).

Built-in panes deviate; direct children of `.workspace-leaf-content` per view type (verified: live):

| `data-type` | Direct children, in order |
|---|---|
| `markdown`, `empty`, `backlink`, `outgoing-link`, `file-properties` | `.view-header`, `.view-content` |
| `bookmarks`, `outline`, `all-properties` | `.nav-header`, `.view-header`, `.view-content` (so `contentEl` is `children[2]`) |
| `file-explorer` | `.nav-header`, `.nav-files-container` |
| `tag` | `.nav-header`, `.tag-container` |
| `search` | `.search-row`, `.search-info-container`, `.search-params`, `.search-results-info`, `.search-result-container` |

A leaf whose view has not been shown since start-up is deferred: its `.workspace-leaf-content` is empty, has the
extra class `node-insert-event` and `data-type="undefined"`, while its tab header already carries the real
`data-type` (verified: live). The content is built when the tab is first revealed.

Empty tab (`data-type="empty"`, verified: live):

```
.view-content
  .empty-state
    .empty-state-container
      .empty-state-title
      .empty-state-action-list
        .text-icon-button.tappable.mod-pill.empty-state-action xN [role="button"] [tabindex="0"] [aria-label]
          span.text-button-icon > svg
          span.text-button-label
          span.empty-state-hotkey ?
```

### 3.5 Status bar

```
.status-bar
  .status-bar-item.plugin-<plugin-id> xN        {+ .mod-clickable; [aria-label] [data-tooltip-position="top"] optional}
    span.status-bar-item-icon ? > svg
    span.status-bar-item-segment xN ?
```

`Plugin.addStatusBarItem()` returns a new empty `div.status-bar-item.plugin-<manifest id>` appended as the last child
of `.status-bar` (verified: live with a probe plugin whose id is `probe`; core items are `plugin-backlink`,
`plugin-properties`, `plugin-editor-status`, `plugin-word-count`, `plugin-sync`). In 1.15 the bar is a small floating strip pinned to the bottom-right
corner, not a full-width row (verified: live). Boot progress uses `.status-bar-item.mod-loading` with
`.progress-bar-indicator`, `.progress-bar-line`, `.progress-bar-subline.mod-increase|.mod-decrease` (verified: css).

## 4. Sidebar panes

All tree-like panes share one row structure. Learn it once (verified: live):

```
.tree-item                                      {+ .is-collapsed}
  .tree-item-self                               {the row. + .is-clickable, .mod-collapsible, .tappable,
                                                 .is-active (current file/heading), .is-selected (multi-select),
                                                 .has-focus (keyboard focus), .is-being-renamed,
                                                 .is-being-dragged-over (css)}
                                                [draggable="true" where draggable]
                                                [style: margin-inline-start, padding-inline-start]  {indent per depth}
    .tree-item-icon ?                           {+ .collapse-icon (+ .is-collapsed) when it is the fold arrow}
      svg.svg-icon.right-triangle | svg.svg-icon.<icon>
    .tree-item-inner                            {label; may contain .tree-item-inner-text and .tree-item-inner-subtext}
    .tree-item-flair-outer ?
      span.tree-item-flair                      {count badge}
  .tree-item-children ?                         {child rows; first child is a sizing div used by virtual scrolling}
```

The scroll container of each tree holds one anonymous wrapper `div`, whose first child is an empty sizing `div`
(inline `width`, `height`, `margin-bottom`), followed by the rows. Rows outside the viewport are not in the DOM.

### 4.1 File explorer (`data-type="file-explorer"`)

```
.workspace-leaf-content [data-type="file-explorer"]
  .nav-header
    .nav-buttons-container
      .clickable-icon.nav-action-button xN [aria-label]       {+ .is-active for toggled buttons (css)}
    .search-input-container ?                   {filter box, display:none by default}
      input[type="search"] [enterkeyhint="search"] [spellcheck="false"] [placeholder]
      .search-input-clear-button [aria-label]
  .nav-files-container.node-insert-event
    div
      div                                       {sizer}
      .tree-item.nav-folder                     {+ .is-collapsed}
        .tree-item-self.nav-folder-title.is-clickable.mod-collapsible [data-path=<folder path>] [draggable="true"]
          .tree-item-icon.collapse-icon         {+ .is-collapsed}
            svg.svg-icon.right-triangle
          .tree-item-inner.nav-folder-title-content
        .tree-item-children.nav-folder-children
          div                                   {sizer}
          .tree-item.nav-folder | .tree-item.nav-file ...
      .tree-item.nav-file
        .tree-item-self.nav-file-title.tappable.is-clickable [data-path=<file path with extension>] [draggable="true"]
                                                {+ .is-active: file shown in the active leaf}
          .tree-item-inner.nav-file-title-content           {basename without extension}
          .nav-file-tag ?                       {extension label for non-markdown files, for example "png"}
```

No `.view-header` and no `.view-content` in this pane. Themes and plugins (file-colour, icon-folder style plugins)
select rows by `[data-path="..."]`. The root folder has no row.

### 4.2 Search (`data-type="search"`)

```
.workspace-leaf-content [data-type="search"]
  .search-row
    .search-input-container.global-search-input-container
      input[type="search"]
      .search-input-clear-button
      .input-right-decorator.clickable-icon [aria-label]      {match case}
    .clickable-icon [aria-label]                {search settings}
  .search-info-container
  .search-params                                {.setting-item.mod-toggle x4, see 7.4}
  .search-results-info
    .clickable-icon.search-results-result-count > span + .more-options-icon
    select.dropdown                             {sort order; plus a hidden select.dropdown.is-measuring twin}
  .search-result-container.mod-global-search.node-insert-event
    .search-results-children
      div                                       {sizer}
      .tree-item.search-result xN               {+ .is-collapsed}
        .tree-item-self.search-result-file-title.is-clickable [draggable="true"]
          .tree-item-icon.collapse-icon > svg.svg-icon.right-triangle
          .tree-item-inner                      {file name; matched part in span.search-result-file-matched-text}
          .tree-item-flair-outer > span.tree-item-flair
        .search-result-file-matches
          div                                   {sizer}
          .search-result-file-match.tappable xN
            span xN, span.search-result-file-matched-text xN  {context text and highlighted hits}
            .search-result-hover-button.mod-top    [aria-label] > svg
            .search-result-hover-button.mod-bottom [aria-label] > svg
```

### 4.3 Backlinks (`backlink`) and outgoing links (`outgoing-link`)

```
.workspace-leaf-content [data-type="backlink"]
  .view-header ...
  .view-content
    .nav-header                                 {same shape as 4.1}
    .backlink-pane.node-insert-event
      .tree-item-self.is-clickable [aria-label] [data-tooltip-position="left"]   {section header "Linked mentions"}
        span.tree-item-icon.collapse-icon > svg
        .tree-item-inner
        .tree-item-flair-outer > span.tree-item-flair
      .search-result-container                  {then identical to the search result tree of 4.2}
        .search-results-children ...
      .tree-item-self.is-clickable.is-collapsed {"Unlinked mentions"}
      .search-result-container [style: display:none while collapsed]
```

Outgoing links use `.outgoing-link-pane` instead of `.backlink-pane`, and flat rows:

```
.search-result-container
  .tree-item-self.is-clickable.outgoing-link-item xN [draggable="true"]   {unresolved: [aria-label] and no draggable}
    span.tree-item-icon > svg
    .tree-item-inner
      .tree-item-inner-text
      .tree-item-inner-subtext ?                {folder or parent note}
```

Backlinks shown inside a note use the container `.embedded-backlinks` at the end of the editor / reading view
(present but empty and hidden by default) (verified: live for the container only).

### 4.4 Outline (`outline`), tags (`tag`), bookmarks (`bookmarks`), properties (`all-properties`)

Outline, bookmarks and all-properties are `.nav-header` + `.view-header` + `.view-content`, with the generic tree
directly in `.view-content.node-insert-event > div`. The tag pane has no view header or view content: its tree sits
in `.tag-container.node-insert-event > div` after the `.nav-header`. Rows:

```
{outline}    .tree-item > .tree-item-self.is-clickable[.mod-collapsible][.is-active] [draggable="true"]
               > .tree-item-icon.collapse-icon ? + .tree-item-inner
{tags}       .tree-item > .tree-item-self.tag-pane-tag.is-clickable[.mod-collapsible]
               > .tree-item-icon.collapse-icon ?
               + .tree-item-inner > .tree-item-inner-text > span.tag-pane-tag-parent + span.tree-item-inner-text
               + .tree-item-flair-outer > span.tag-pane-tag-count.tree-item-flair
{bookmarks}  .tree-item [data-path=<title or path>] > .tree-item-self.bookmark.is-clickable[.mod-collapsible][.is-active]
               [draggable="true"]
               > .tree-item-icon[.collapse-icon] > svg
               + .tree-item-inner > span.tree-item-inner-text
             {empty state: .pane-empty.bookmarks-pane-empty}
{properties} .tree-item > .tree-item-self.tappable.is-clickable
               > .tree-item-icon > svg + .tree-item-inner > .tree-item-inner-text
               + .tree-item-flair-outer > span.tree-item-flair
```

`span.tag-pane-tag-parent` holds the parent path (`area/`) of a nested tag and is empty for top-level tags.
The "file properties" pane (`file-properties`) renders the same `.metadata-container` as the editor (section 5.3)
directly inside `.view-content`, followed by a hidden `.pane-empty`.

## 5. Markdown view

`.workspace-leaf-content[data-type="markdown"]` has `data-mode="source"` for both editing modes and
`data-mode="preview"` for reading. `.view-content` always contains both subtrees; the inactive one has inline
`display:none` (verified: live).

```
.view-content
  .markdown-source-view.cm-s-obsidian.mod-cm6.node-insert-event
                                                {+ .is-live-preview   (absent in source mode)
                                                 + .is-readable-line-width
                                                 + .is-folding
                                                 + .show-properties   (properties setting = visible)}
    .cm-editor.<generated>.<generated>          {+ .cm-focused}
      .cm-announced [aria-live="polite"]
      .cm-scroller [tabindex="-1"]
        .cm-gutters.cm-gutters-before ? [aria-hidden]  {only with line numbers on}
          .cm-gutter.cm-lineNumbers
            .cm-gutterElement xN                {+ .cm-active on the cursor line}
        .cm-sizer
          .inline-title [contenteditable="true"] [spellcheck] [tabindex="-1"] [enterkeyhint="done"]
          .metadata-container ...               {5.3}
          .cm-contentContainer
            .cm-content.cm-lineWrapping [contenteditable="true"] [role="textbox"] [aria-multiline="true"]
                                         [data-language="hypermd"] [spellcheck] [style: tab-size, padding-bottom]
              .cm-line xN [dir]                 {5.1}
              .cm-embed-block xN ...            {live preview block widgets, 5.1}
          .embedded-backlinks
        .cm-layer.cm-layer-above.cm-cursorLayer [aria-hidden]
        .cm-layer.cm-selectionLayer [aria-hidden]
  .markdown-reading-view
    .markdown-preview-view.markdown-rendered.node-insert-event
                                                {+ .is-readable-line-width, .allow-fold-headings, .allow-fold-lists,
                                                   .show-indentation-guide, .show-properties
                                                 + every value of the note's `cssclasses` property (inferred)}
      .markdown-preview-sizer.markdown-preview-section [style: padding-bottom, min-height]
        .markdown-preview-pusher                {sizer for virtualisation}
        .mod-header.mod-ui
          .inline-title [contenteditable="true"]
          .metadata-container ...
        .el-pre.mod-frontmatter.mod-ui          {hidden raw frontmatter: pre.frontmatter.language-yaml}
        .el-<tag> xN                            {one wrapper per top-level block, 5.2}
        .mod-footer.mod-ui ?                    {(js) class exists in the bundle; holds in-document backlinks; not captured}
```

`.inline-title` and `.metadata-container` live inside `.cm-sizer`, above `.cm-contentContainer`, not inside
`.cm-content`. Minimal has 50 selectors on `.cm-contentContainer` and 5 on `.cm-sizer`.

### 5.1 Editor line and token classes (verified: live; the editor researcher owns the complete list)

Line classes on `.cm-line`: `cm-active`, `HyperMD-header HyperMD-header-N`, `HyperMD-list-line HyperMD-list-line-N`,
`HyperMD-task-line` (+ `[data-task="<char>"]`), `HyperMD-quote HyperMD-quote-N`, `HyperMD-callout`,
`HyperMD-codeblock HyperMD-codeblock-bg` (+ `-begin`/`-end` and `-begin-bg`/`-end-bg`), `HyperMD-footnote`,
`HyperMD-hr HyperMD-hr-bg` (source mode), `hr` (live preview), `HyperMD-table-row HyperMD-table-row-N HyperMD-table-2`,
`HyperMD-math`.

Inline span classes: `cm-header cm-header-N`, `cm-strong`, `cm-em`, `cm-strikethrough`, `cm-highlight`,
`cm-inline-code`, `cm-link`, `cm-url`, `cm-hmd-internal-link` (+ `cm-link-alias`, `cm-link-has-alias`,
`cm-link-alias-pipe`), `cm-hmd-embed`, `cm-hashtag cm-hashtag-begin|cm-hashtag-end cm-meta cm-tag-<name>`,
`cm-comment`, `cm-quote cm-quote-N`, `cm-list-N`, `cm-hmd-list-indent cm-hmd-list-indent-N`, `cm-indent-spacing`,
`cm-footref`, `cm-hmd-footnote`, `cm-hmd-barelink`, `cm-math`, `cm-hmd-frontmatter`, `cm-hmd-codeblock`,
`cm-formatting cm-formatting-<kind>` on every syntax marker (`-header`, `-strong`, `-em`, `-code`, `-code-block`,
`-link`, `-link-string`, `-list -list-ul|-list-ol`, `-quote -quote-N`, `-task`, `-hashtag`, `-highlight`,
`-strikethrough`, `-math`, `-embed`). Code inside fences uses classic CodeMirror token names (`cm-keyword`, `cm-def`,
`cm-string-2`, `cm-variable-2`, `cm-comment`, `cm-atom`, `cm-number`, `cm-property`, `cm-meta`).

Live preview widgets:

```
.cm-line
  .cm-fold-indicator [contenteditable="false"] {+ .is-collapsed}
    .collapse-indicator.collapse-icon > svg.svg-icon.right-triangle
  img.cm-widgetBuffer [aria-hidden] xN          {CodeMirror widget guards}
  span.cm-hmd-internal-link > span.cm-underline [draggable="true"]   {unresolved: wrapped in span.is-unresolved}
  span.cm-link > span.cm-underline
  span.external-link                            {the trailing "opens outside" marker}
  span.list-bullet | span.list-number
  label.task-list-label > input.task-list-item-checkbox [type="checkbox"] [data-task]
  span.code-block-flair                         {language label on the opening fence line}
  span.math > mjx-container
.cm-embed-block.cm-callout [contenteditable="false"] [tabindex="-1"]
  .markdown-rendered.show-indentation-guide > .callout ...   {same as 5.2}
  .embed-actions
    .embed-action.edit-block-button [aria-label]  {"edit this block"}
.cm-embed-block.cm-table-widget.markdown-rendered [contenteditable="false"]
  .table-wrapper
    table.table-editor
      thead/tbody > tr > th|td > .table-cell-wrapper   {+ .table-col-drag-handle / .table-row-drag-handle}
    .table-row-btn [aria-label], .table-col-btn [aria-label]
.cm-embed-block.math.math-block
.internal-embed.markdown-embed.inline-embed.is-loaded [src] [alt] [data-type] [contenteditable="false"]
  .embed-title.markdown-embed-title
  .markdown-embed-content.node-insert-event > .markdown-preview-view.markdown-rendered ...
  .markdown-embed-link [aria-label] > svg
```

### 5.2 Rendered markdown (reading view, embeds, popovers, `MarkdownRenderer.render`)

Inside the reading view each top-level block is wrapped: `div.el-h1` ... `div.el-h6`, `div.el-p`, `div.el-ul`,
`div.el-ol`, `div.el-pre`, `div.el-table`, `div.el-blockquote`, `div.el-hr`, `div.el-div` (callouts and other divs).
`MarkdownRenderer.render()` into a plugin element produces the same block markup **without** the `el-*` wrappers
and without list bullets / collapse indicators (verified: live, `markdown-renderer-render-full`).

```
h1..h6 [data-heading=<text>] [dir="auto"]
  span.heading-collapse-indicator.collapse-indicator.collapse-icon > svg   {reading view only}
p [dir="auto"]
a.internal-link [href=<linktext>] [data-href=<linktext>] [target="_blank"] [rel="noopener nofollow"]
                                                {+ .is-unresolved; [aria-label] only when display text differs}
a.external-link [href] [rel="noopener nofollow"] [target="_blank"] [aria-label=<url>]
a.tag [href="#<tag>"]
strong, em, del, code, mark [data-highlight]
sup.footnote-ref#fnref-... [data-footnote-id] > a.footnote-link [data-footref]
span.math.math-inline.is-loaded, div.math.math-block.is-loaded
ul | ol                                         {ul: + .has-list-bullet in reading view; task lists: + .contains-task-list}
  li [data-line] [dir="auto"]
    span.list-bullet                            {reading view}
    span.list-collapse-indicator.collapse-indicator.collapse-icon ?
  li.task-list-item [data-task="<status char or empty>"] [data-line]     {+ .is-checked for any non-space status}
    input.task-list-item-checkbox [type="checkbox"] [data-line] [checked]
pre.language-<lang>
  code.language-<lang>.is-loaded                {Prism tokens: span.token.<type>...}
  button.copy-code-button > svg
table > thead > tr > th , tbody > tr > td       {reading view wrapper div.el-table gets inline overflow-x}
blockquote [dir="auto"]
hr
.callout [data-callout=<type, lower case>] [data-callout-fold="" | "+" | "-"] [data-callout-metadata]
                                                {+ .is-collapsible, .is-collapsed}
  .callout-title [dir="auto"]
    .callout-icon > svg
    .callout-title-inner
    .callout-fold ? > svg                       {+ .is-collapsed}
  .callout-content                              {display:none while collapsed}
span.internal-embed.markdown-embed.inline-embed.is-loaded [src] [alt]   {note embed; images use .image-embed}
  .embed-title.markdown-embed-title
  .markdown-embed-content > .markdown-preview-view.markdown-rendered.show-indentation-guide ...
section.footnotes > hr + ol > li#fn-... [data-footnote-id] > p > a.footnote-backref.footnote-link
```

Callout icon and colour are driven by CSS, not by JavaScript tables (verified: js + css): the renderer reads the
element's `data-callout-icon` attribute, otherwise the computed value of `--callout-icon` on the `.callout`, and
passes it to the icon resolver. The colour is `--callout-color`, which in 1.15.1 holds a complete CSS colour
(`.callout` sets it to `var(--callout-default)`, which resolves through `--color-blue` to a colour value; the base
CSS mixes it with `color-mix()` and has no `rgb(var(--callout-color))` usage left) (verified: css + live computed
value). Public documentation and older snippets describe `--callout-color` as an `r, g, b` triplet; such snippets
do not produce a valid colour under the 1.15.1 rules (inferred). Snippets define custom callouts by setting
`--callout-color` and `--callout-icon` on `.callout[data-callout="x"]`. Built-in mapping
(type aliases share a row):

| `data-callout` | colour token | icon id |
|---|---|---|
| (default), `note` | `--callout-default` | `lucide-pencil` |
| `abstract`, `summary`, `tldr` | `--callout-summary` | `lucide-clipboard-list` |
| `info` | `--callout-info` | `lucide-info` |
| `todo` | `--callout-todo` | `lucide-check-circle-2` |
| `important` | `--callout-important` | `lucide-flame` |
| `tip`, `hint` | `--callout-tip` | `lucide-flame` |
| `success`, `check`, `done` | `--callout-success` | `lucide-check` |
| `question`, `help`, `faq` | `--callout-question` | `help-circle` (bare Lucide name) |
| `warning`, `caution`, `attention` | `--callout-warning` | `lucide-alert-triangle` |
| `failure`, `fail`, `missing` | `--callout-fail` | `lucide-x` |
| `danger`, `error` | `--callout-error` | `lucide-zap` |
| `bug` | `--callout-bug` | `lucide-bug` |
| `example` | `--callout-example` | `lucide-list` |
| `quote`, `cite` | `--callout-quote` | `quote-glyph` (legacy alias) |

Minimal styles 22 different `[data-task="<char>"]` values on task items, so the status character must be exposed
exactly as typed.

### 5.3 Properties (frontmatter editor)

```
.metadata-container [tabindex="-1"] [data-property-count=<n>]   {+ .is-collapsed, .mod-error (css)}
  .metadata-error-container                     {display:none}
  .metadata-properties-heading [tabindex="0"]
    .collapse-indicator.collapse-icon > svg.svg-icon.right-triangle
    .metadata-properties-title
  .metadata-content
    .metadata-properties
      .metadata-property xN [tabindex="0"] [data-property-key=<key>]   {+ .has-focus (css)}
        .metadata-property-key
          span.metadata-property-icon [aria-disabled] > svg
          input.metadata-property-key-input [type="text"] [autocapitalize="none"] [enterkeyhint="next"]
        .metadata-property-value [data-property-type="text"|"multitext"|"tags"|"aliases"|"number"|"checkbox"|"date"|"datetime"]
          {text}      .metadata-input-longtext [contenteditable="true"] [placeholder] [tabindex="0"]
                      {a value that is a single wikilink renders instead as
                       .metadata-link > .metadata-link-inner.internal-link [data-href] [draggable] + .metadata-link-flair}
          {lists}     .multi-select-container [tabindex="-1"]
                        .multi-select-pill xN [tabindex="0"]      {+ .is-invalid (css)}
                          .multi-select-pill-content
                          .multi-select-pill-remove-button > svg
                        .multi-select-input [contenteditable="true"] [tabindex="0"]
          {number}    input.metadata-input.metadata-input-number [type="number"] [inputmode="decimal"] [step="any"]
          {checkbox}  input.metadata-input-checkbox [type="checkbox"] [data-indeterminate]
          {date}      input.metadata-input.metadata-input-text.mod-date [type="date"] + .clickable-icon [aria-label]
        .clickable-icon.metadata-property-warning-icon [aria-label]   {display:none unless type mismatch}
    .metadata-add-button.text-icon-button [tabindex="0"]
      span.text-button-icon > svg + span.text-button-label
```

Registered property widget ids (verified: live, `app.metadataTypeManager.registeredTypeWidgets`): `aliases`,
`checkbox`, `date`, `datetime`, `file`, `folder`, `multitext`, `property`, `number`, `tags`, `text`. Only `text`,
`tags`, `aliases`, `date`, `number`, `checkbox` were rendered in the scratch vault; that the other ids appear
verbatim as `data-property-type` is inferred. The base CSS itself selects only on `checkbox`, `number` and `tags`.

## 6. Shared primitives

| Name | Structure | Notes |
|---|---|---|
| Clickable icon | `div|span|button.clickable-icon [aria-label]` > `svg.svg-icon.<id>` | The one button style for all icon buttons. + `.is-active`, `.mod-warning`, `[aria-disabled="true"]`. |
| Icon | `svg.svg-icon.<resolved id>` with `width`, `height` 24, `viewBox`, `fill="none"`, `stroke="currentColor"`, `stroke-width="2"`, round caps and joins | Size comes from CSS (`--icon-size`), not from the attributes. Section 12. |
| Text + icon button | `.text-icon-button` > `span.text-button-icon` + `span.text-button-label` | + `.mod-pill`, `.mod-destructive` |
| Search box | `.search-input-container` > `input[type="search"]` + `.search-input-clear-button` | `SearchComponent`. + `.mod-raised`, `.global-search-input-container`. Optional `.input-right-decorator`. |
| Collapse arrow | `.collapse-icon` (+ `.is-collapsed`) > `svg.svg-icon.right-triangle` | Also `.collapse-indicator` in the editor, headings and properties. Rotation is done in CSS. |
| Count / tag badge | `.tree-item-flair`, `.nav-file-tag`, `.suggestion-flair`, `.flair` | |
| Raised surface | `.mod-raised` | Marks floating pill-shaped chrome (view actions, modal buttons, prompt input, mobile navbar). |
| Empty pane text | `.pane-empty` | |
| Utility classes | `u-muted`, `u-small`, `u-numeric`, `u-center-text`, `u-pop`, `u-break-word`, `u-clickable`, `u-faded-text` | (verified: css) |
| DOM insert hook | `.node-insert-event` | Added by `onNodeInserted`; a CSS animation name is the trigger. Keep the class when re-implementing that helper (inferred). |
| Touch hook | `.tappable` | Present on every row/button that should react to touch. |

## 7. Overlays

### 7.1 Modal (`Modal`)

```
.modal-container                                {+ .mod-dim (dimBackground), + .mod-confirmation for confirm dialogs}
  .modal-bg [style: opacity]                    {Modal.bgEl}
  .modal                                        {Modal.modalEl. + .mod-lg, .mod-settings, .mod-sidebar-layout,
                                                   .mod-community-modal, plugin classes}
    .modal-header-button.mod-raised.clickable-icon > svg.svg-icon.lucide-x      {close button, first child}
    .modal-header                               {Modal.headerEl}
      .modal-title                              {Modal.titleEl; setTitle() fills it}
    .modal-content                              {Modal.contentEl}
    .modal-button-container ?                   {confirm dialogs: button.mod-cancel, button, button.mod-cta,
                                                   button.mod-warning}
```

Instance fields that hold elements: `containerEl`, `bgEl`, `modalEl`, `headerEl`, `titleEl`, `contentEl`
(verified: live). The close button class is `modal-header-button` in 1.15; `modal-close-button` now exists only on
the image lightbox, though the base CSS still styles both names (verified: js + css). See section 14.

### 7.2 Prompt (`SuggestModal`, `FuzzySuggestModal`, command palette, quick switcher)

```
.modal-container.mod-dim
  .modal-bg
  .prompt                                       {replaces .modal; SuggestModal.modalEl}
    .prompt-input-container.mod-raised
      input.prompt-input [type="text"] [placeholder] [autocapitalize="off"] [spellcheck="false"] [enterkeyhint="done"]
      .prompt-input-cta
      .search-input-clear-button
    .prompt-results                             {SuggestModal.resultContainerEl}
      .suggestion-item xN                       {+ .is-selected (exactly one), + .mod-complex for two-column rows}
        {renderSuggestion(value, el) fills el; FuzzySuggestModal writes text with span.suggestion-highlight}
        .suggestion-content ?
          .suggestion-title                     {+ span.suggestion-prefix, span.suggestion-highlight}
          .suggestion-note ?
        .suggestion-aux ?
          kbd.suggestion-hotkey ? | span.suggestion-flair ?
      .suggestion-empty ?                       {emptyStateText}
    .prompt-instructions ?                      {setInstructions}
      .prompt-instruction xN
        span.prompt-instruction-command + span
```

Quick switcher rows are also `[draggable="true"]`.

### 7.3 Suggestion popup (`EditorSuggest`, `AbstractInputSuggest`, `PopoverSuggest`)

```
.suggestion-container [style: left, top|bottom]            {child of body; + .mod-search-suggestion for search-operator hints (css)}
  .suggestion
    .suggestion-item xN                         {same row contract as 7.2}
  .prompt-instructions ?
```

### 7.4 Settings modal and `Setting`

```
.modal.mod-settings.mod-sidebar-layout
  .modal-header-button.mod-raised.clickable-icon
  .modal-header
    .modal-title
      .clickable-icon.modal-setting-back-button.mod-raised   {back arrow; shown on phones}
      div                                       {current tab name}
  .modal-content.vertical-tabs-container
    .vertical-tab-header [tabindex="-1"]
      .setting-search-container > .search-input-container.mod-raised
      .setting-search-results                   {display:none unless searching}
      .vertical-tab-header-group-container
        .vertical-tab-header-group x3
          .vertical-tab-header-group-title      {"Options", "Core plugins", "Community plugins"}
          .vertical-tab-header-group-items [data-section="options"|"core-plugins"|"community-plugins"]
            .vertical-tab-nav-item.tappable xN [data-setting-id=<tab id>] [tabindex="-1"]    {+ .is-active}
              .vertical-tab-nav-item-icon > svg
              .vertical-tab-nav-item-title
              .vertical-tab-nav-item-chevron > svg
    .vertical-tab-content-container [tabindex="-1"]
      .vertical-tab-content                     {SettingTab.containerEl; PluginSettingTab.display() renders here}
        .setting-group xN ?                     {1.15 grouping (SettingGroup); + .mod-list, .mod-no-icon}
          .setting-item.setting-item-heading ?  {group title}
          .setting-group-search
          .setting-items
            .setting-item xN
        .setting-item xN                        {plugins usually append these directly}
```

A community plugin's `PluginSettingTab` is listed under `data-section="community-plugins"` with `data-setting-id`
equal to the plugin id and the plugin name as title; its nav item has no `.vertical-tab-nav-item-icon` child, only
title and chevron. `display()` renders into `.vertical-tab-content`, which then holds the plugin's `.setting-item`
elements directly (verified: live with a probe plugin). Built-in tab ids: `about`,
`appearance`, `interface`, `editor`, `file`, `hotkeys`, `keychain`, `plugins`, `community-plugins` (verified: live).

One `Setting` (verified: live, every component type; `desktop-dark-modal-plugin-with-settings`):

```
.setting-item [tabindex="-1"]                   {Setting.settingEl. + .setting-item-heading (setHeading),
                                                   .mod-toggle (has a toggle), .is-disabled (setDisabled),
                                                   + classes from setClass(); core also uses .mod-navigable}
  .setting-item-info                            {Setting.infoEl}
    .setting-item-name                          {Setting.nameEl; setTooltip puts aria-label here}
    .setting-item-description                   {Setting.descEl; always present, may be empty}
  .setting-item-control                         {Setting.controlEl; always present}
    {addToggle}        label.checkbox-container [tabindex="0"] > input[type="checkbox"] [tabindex="-1"]
                         {+ .is-enabled when on, + .is-disabled}
    {addText}          input[type="text"] [spellcheck="false"] [placeholder]
    {addSearch}        .search-input-container > input[type="search"] + .search-input-clear-button
    {addTextArea}      textarea [spellcheck="false"]
    {addDropdown}      select.dropdown [style: --dropdown-fitted-width] > option xN
                       + select.dropdown.is-measuring [aria-hidden] [tabindex="-1"]   {hidden twin used to fit width}
    {addSlider}        span.slider-value ? + input.slider [type="range"] [min] [max] [step] [data-ignore-swipe]
                         [style: --slider-fill-ratio]
    {addButton}        button                    {setCta: .mod-cta; setWarning: .mod-destructive.mod-cta;
                                                  setIcon: svg child; setTooltip: aria-label; setDisabled: [disabled]}
    {addExtraButton}   .clickable-icon.extra-setting-button [tabindex="0"] [aria-label] > svg
    {addColorPicker}   input[type="color"]
    {addMomentFormat}  input[type="text"] [placeholder=<default format>]
    {addProgressBar}   .setting-progress-bar > .setting-progress-bar-inner [style: width]
```

Notes: `setWarning()` on a button now yields `mod-destructive mod-cta`; the base CSS still has `button.mod-warning`
rules and confirm dialogs still use it, so support both (verified: live + css). The toggle is a `label` whose state
is the class `is-enabled`, not the checkbox's `checked` attribute. `.setting-item-heading` created by `setHeading()`
has the same four children as a normal item. Hotkey rows add `.setting-command-hotkeys`, `span.setting-hotkey`
(+ `.mod-empty`), `span.setting-hotkey-icon.setting-delete-hotkey`, `span.clickable-icon.setting-add-hotkey-button`.

### 7.5 Menu (`Menu`)

```
.menu [style: left, top]                        {child of body. Phone: .menu.mod-sheet (bottom sheet)}
  .menu-grabber                                 {drag handle, visible on sheets only}
  .menu-scroll
    .menu-group xN                              {one per section; groups are separated by .menu-separator}
      .menu-item.tappable xN [data-section=<section> when set via setSection]
                                                {+ .selected (keyboard/hover), .is-disabled, .is-warning (setWarning),
                                                   .mod-checked, .has-submenu, .is-label (setIsLabel; no .tappable)}
        .menu-item-icon                         {always present; empty when no icon}
          svg ?
        .menu-item-title
        .menu-item-icon.mod-checked ? > svg.svg-icon.lucide-check     {setChecked(true)}
        .menu-item-icon.mod-submenu ? > svg.svg-icon.lucide-chevron-right
    .menu-separator xN
```

A submenu is another `.menu` appended to `body` next to its parent, not nested inside it. Note the selected-row
class is `selected`, without the `is-` prefix. Items added with `setSection()` are grouped and the groups ordered by
the app; an unknown section name was placed before the default group in the test (verified: live; the full ordering
rule belongs to the menu API researcher).

### 7.6 Notice

```
.notice-container                               {child of body, created on first notice, removed when empty}
  .notice xN                                    {Notice.containerEl. + .is-loading (css)}
    .notice-message                             {Notice.messageEl (= noticeEl); setMessage() replaces its content,
                                                   a DocumentFragment is appended as is}
    .notice-button-container ?                  {created by addButton()}
      .notice-cta xN [role="button"] [tabindex="0"]
```

Instance fields (verified: live): `containerEl` is the `.notice`; `messageEl` and the deprecated `noticeEl` are both
the `.notice-message`. `hide()` removes the notice after its exit animation; the container goes when it is empty.
Dismissal by click was not confirmed in the hidden observation window.

### 7.7 Tooltip

```
.tooltip [style: top, left, width, height]      {child of body; + .mod-right | .mod-left | .mod-top (bottom is default)}
  {text node}
  .tooltip-arrow
```

Tooltips are not per-component: one delegated `pointerover` listener on `body` shows a tooltip for any element with
an `aria-label` attribute (verified: js). Elements tune it with `data-tooltip-position` (`top`, `bottom`, `left`,
`right`), `data-tooltip-delay` (ms), `data-tooltip-classes` (space separated), `data-tooltip-gap`.
`setTooltip(el, text, {placement, delay, classes, gap})` sets `aria-label` and exactly those four attributes
(verified: live). Consequence for HakDoc: plugin
elements with `aria-label` expect a tooltip for free.

### 7.8 Hover popover (page preview)

```
.popover.hover-popover [style: left, top]       {child of body; HoverPopover.hoverEl. + .is-loaded (theme usage)}
  .markdown-embed.is-loaded
    .markdown-embed-content.node-insert-event
      .markdown-preview-view.markdown-rendered.node-insert-event.show-indentation-guide.allow-fold-headings
                             .allow-fold-lists.show-properties
        .markdown-preview-sizer.markdown-preview-section ...
    .markdown-embed-content [style: display:none] {editable twin}
    .markdown-embed-link [aria-label] > svg
  .popover-arrow ?                              {(js/css) only for the "follow link" popover variant .follow-link-popover}
```

## 8. Mobile helper names that also exist on desktop

`.workspace-drawer-vault-switcher`, `.workspace-drawer-vault-name`, `.workspace-drawer-vault-actions` are used by
the desktop vault profile (3.2) despite the `drawer` prefix. Do not rename them per platform.

## 9. Mobile layout

Switch (verified: js): tablet when `matchMedia("(min-width: 600px) and (min-height: 600px)")` matches, otherwise
phone; re-evaluated on change, except while the soft keyboard is open. `Platform.isMobile` is decided at start-up and
needs a reload to change. The mobile workspace layout is stored separately (`.obsidian/workspace-mobile.json`).

Shell (verified: live; `phone-dark-01-main`, `tablet-dark-01-main`):

```
.app-container
  .horizontal-main-container
    .workspace                                  {+ .is-left-sidedock-open.is-primary-sidedock-open etc. as on desktop}
      .workspace-drawer.mod-primary.mod-left    {left drawer; display:none when closed; + .is-pinned (tablet only)}
        .workspace-drawer-inner
          .side-dock-ribbon.mod-primary.workspace-drawer-ribbon   {ribbon strip inside the drawer (tablet shows it)}
            .side-dock-actions > .clickable-icon.side-dock-ribbon-action xN
            .side-dock-settings
          .workspace-drawer-header
            .workspace-drawer-header-left
              .workspace-drawer-header-name
                label.workspace-drawer-header-switcher        {left drawer: vault name + native select}
                  span.workspace-drawer-header-name-text
                  span.workspace-drawer-header-name-chevron > svg
                  select > option
                .workspace-drawer-header-name-text            {right drawer: plain text}
              .workspace-drawer-header-info                   {"N files, M folders"; right: -info-item children}
            .clickable-icon.workspace-drawer-header-icon.mod-raised.mod-settings   {left only}
            .clickable-icon.workspace-drawer-header-icon.mod-raised.mod-pin
          .workspace-drawer-tab-container
            .workspace-drawer-active-tab-container
              .workspace-drawer-tab-options.is-collapsed      {pane picker; loses .is-collapsed when opened}
                .workspace-tab-header.workspace-drawer-tab-select [data-ignore-swipe]
                  .workspace-tab-header-inner
                    span.workspace-tab-header-inner-icon > svg
                    span.workspace-tab-header-inner-title
                    .workspace-tab-header-inner-chevron > svg
                .workspace-drawer-tab-options-list
                  .workspace-tab-header.tappable xN [data-type] [aria-label] [draggable="false"]   {+ .is-active}
              .workspace-drawer-active-tab-content
                .workspace-leaf > .workspace-leaf-content [data-type] ...     {same pane trees as section 4}
        hr.workspace-leaf-resize-handle.tappable
      .workspace-split.mod-vertical.mod-root.mod-visible
        .workspace-tabs.mod-active.mod-visible.mod-top.mod-top-left-space.mod-top-right-space
          .workspace-tab-header-container       {zero-height on phone; a normal tab row on tablet}
            .sidebar-toggle-button.mod-primary.mod-left
            .workspace-tab-header-container-inner > .workspace-tab-header ...
            .workspace-tab-header-new-tab, .workspace-tab-header-spacer, .workspace-tab-header-tab-list
            .sidebar-toggle-button.mod-secondary.mod-right
          .workspace-tab-container > .workspace-leaf.mod-active > .workspace-leaf-content
            .view-header
              .view-header-left
                button.view-action.clickable-icon.mod-left-split-toggle.mod-raised.sidebar-toggle-button
                       .mod-primary.mod-left [aria-label]     {mobile-only first child}
                .view-header-nav-buttons
              .view-header-title-container ...
              .view-actions.mod-raised > button.clickable-icon.view-action xN
            .view-content
      .workspace-drawer.mod-secondary.mod-right ...
  .status-bar                                   {in the DOM, not displayed}
  .mobile-navbar.mod-raised                     {phone: floating pill at the bottom. Tablet: display:none}
    .mobile-navbar-actions
      .mobile-navbar-action.mobile-navbar-action-back    > button.clickable-icon [aria-label] [aria-disabled]
      .mobile-navbar-action.mobile-navbar-action-forward > button.clickable-icon
      .mobile-navbar-action.mobile-navbar-action-quick-switcher > span.clickable-icon
      .mobile-navbar-action.mobile-navbar-action-new-tab > span.clickable-icon
      .mobile-navbar-action.mobile-navbar-action-tabs
        .clickable-icon > svg.svg-icon.tab-frame + .mobile-navbar-tabs-number
      .mobile-navbar-action.mobile-navbar-action-menu.has-longpress-menu.tappable
        span.clickable-icon > svg
        .navbar-action-flair
  .mobile-toolbar ?                             {appears while an editor has focus; body gets .mod-toolbar-open}
    .mobile-toolbar-options-container
      .mobile-toolbar-options-list-container.mod-raised
        .mobile-toolbar-options-list
          .mobile-toolbar-option xN [role="button"] [aria-label] [aria-pressed for toggles] > svg
```

Other mobile-only surfaces (verified: live):

- Tab switcher, phone: `body > .mobile-tab-switcher` > `.mobile-tab-switcher-scroll` > `.mobile-tab-switcher-inner-scroll`
  > `.mobile-tab-group-container` > `.mobile-tab` (+ `.is-active`) > `.mobile-tab-preview` (`.mobile-tab-pin`,
  `.close-button`, `img.mobile-tab-preview-embed`, `.mobile-tab-preview-empty`) + `.mobile-tab-title`; then
  `.mobile-tab-switcher-menubar` with `.mobile-tab-switcher-menu-spacer` x2 and
  `.mobile-tab-switcher-menu-button.tappable`.
- Menus on phone are bottom sheets: `body > .suggestion-bg` (backdrop) followed by `.menu.mod-sheet`; same inner
  tree as 7.5. On tablet menus stay plain `.menu`.
- Modals keep the desktop tree. On phone `.modal` and `.prompt` fill the width and attach to the bottom/top; the
  settings modal shows either the tab list or one tab at a time, with `.modal-setting-back-button` visible.
- Phone `.view-header` is `position: fixed` and floats over the content with pill-shaped `.mod-raised` groups; the
  note text scrolls under it.
- Drawers: phone slides the whole workspace sideways; tablet shows a floating rounded panel, or, when pinned
  (`.workspace-drawer.is-pinned`), a docked column that pushes the root split.

## 10. State and modifier classes

Convention: `is-*` = transient state, `mod-*` = variant or role, `has-*` = contains something, `show-*` / `allow-*`
= setting mirrored as a class. The base CSS contains 298 such classes; the full frequency table is in
`.research/dom/css-classes.json`. The ones a shell implementation must maintain:

| Class | Element(s) | Set when |
|---|---|---|
| `is-active` | `.workspace-tab-header`, `.tree-item-self` (file, heading, bookmark), `.vertical-tab-nav-item`, `.mobile-tab`, `.nav-action-button` | the item is the current one in its container |
| `mod-active` | `.workspace-leaf`, `.workspace-tabs`, `.workspace-tab-header` | belongs to the single active leaf of the window |
| `is-selected` | `.suggestion-item`, `.tree-item-self` (multi-select), table cells, canvas nodes | keyboard / multi selection |
| `selected` | `.menu-item` | highlighted menu row |
| `has-focus` | `.tree-item-self`, `.metadata-property`, `.cm-table-widget`, `.combobox-button` | keyboard focus inside a custom widget (verified: live for tree rows via alt-click) |
| `is-collapsed` | `.tree-item`, `.collapse-icon`, `.cm-fold-indicator`, `.callout`, `.callout-fold`, `li`, headings' wrapper, `.metadata-container`, `.workspace-ribbon`, `.workspace-drawer-tab-options` | folded |
| `is-sidedock-collapsed` | `.workspace-split.mod-sidedock` | sidebar closed |
| `is-left-sidedock-open`, `is-right-sidedock-open`, `is-primary-sidedock-open`, `is-secondary-sidedock-open` | `.workspace` | sidebar open (old and new name together) |
| `mod-root` | the root `.workspace-split` | always |
| `mod-left-split` + `mod-primary-split`, `mod-right-split` + `mod-secondary-split`, `mod-sidedock` | sidebar `.workspace-split` | always |
| `mod-vertical` / `mod-horizontal` | `.workspace-split` | split direction |
| `mod-top`, `mod-top-left-space`, `mod-top-right-space` | `.workspace-tabs` | recomputed on every layout change (verified: js) |
| `mod-stacked` | `.workspace-tabs` | stacked tabs |
| `mod-pinned`, `mod-linked` | `.workspace-tab-header-status-icon` | pinned / linked tab |
| `is-hidden` | `.workspace-leaf` in a stacked group | scrolled out |
| `is-highlighted` | `.workspace-leaf`, `.view-header`, `.workspace-tab-header` | flash after navigation (css) |
| `is-live-preview`, `is-readable-line-width`, `is-folding`, `show-properties` | `.markdown-source-view` | editor settings |
| `is-readable-line-width`, `allow-fold-headings`, `allow-fold-lists`, `show-indentation-guide`, `show-properties` | `.markdown-preview-view` | reading settings |
| `is-unresolved` | `a.internal-link`, editor link span | link target missing |
| `is-loaded` | embeds, code blocks, math | async content ready |
| `is-loading` | `.notice`, generic spinner host | busy (css) |
| `is-checked` | `li.task-list-item` | any non-space task status |
| `is-enabled`, `is-disabled` | `label.checkbox-container`; `.setting-item`, `.menu-item` | toggle on; disabled |
| `mod-cta`, `mod-warning`, `mod-destructive`, `mod-cancel`, `mod-loading` | `button` | button role |
| `mod-toggle`, `setting-item-heading`, `mod-navigable` | `.setting-item` | row kind |
| `mod-dim`, `mod-confirmation` | `.modal-container` | backdrop / dialog kind |
| `mod-settings`, `mod-sidebar-layout`, `mod-lg`, `mod-community-modal` | `.modal` | modal kind |
| `mod-complex` | `.suggestion-item` | row has content + aux columns |
| `mod-checked`, `has-submenu`, `is-warning`, `is-label` | `.menu-item` | menu row kind |
| `mod-sheet` | `.menu` | phone bottom sheet |
| `mod-raised` | floating chrome | see section 6 |
| `mod-clickable` | `.status-bar-item` | has a click handler |
| `has-active-menu` | element whose menu is open | while the menu is shown |
| `is-being-dragged-over`, `is-being-renamed` | tree rows, `.nav-folder` | drag target / inline rename (css) |
| `is-being-dragged` | `.modal-container` | a draggable modal is being moved (css) |
| `mod-at-start`, `mod-at-end`, `mod-fade` | scrollable strip (`.view-header-title-container`) | scroll-edge fade |
| `mod-visible` | mobile root split / tab group | the group currently on screen |

## 11. CSS custom properties

### 11.1 Where they are declared (verified: css)

2300 custom property declarations, 1229 distinct names. After removing the bundled PDF viewer's own variables,
1053 names are declared at document scope and 39 only on a component selector.

| Selector | Declarations | Role |
|---|---|---|
| `body` | 922 | every token and its default |
| `.theme-dark` / `.theme-light` | 61 / 46 | colour scale and the few tokens that differ per scheme |
| `.is-mobile` (+ `.is-mobile.theme-dark`) | 106 (+15) | touch sizes, larger fonts and icons |
| `.is-phone`, `.is-tablet` | 22, 5 | phone / tablet deltas |
| `.mod-macos`, `.is-ios`, `.is-android` | 31, 10, 5 | platform deltas |
| `:root` | 24 | mostly the PDF viewer. App names here: `--h1-weight` ... `--h6-weight` (plus an `@supports (font-variation-settings)` variant), `--safe-area-inset-top|right|bottom|left`, `--preferred-text-scale`, `--keyboard-height` |
| `body, .mermaid`, `[dir=ltr]`, `.mod-rtl` | few | diagram and direction helpers |

Because the defaults sit on `body` (specificity 0,0,1) and the scheme values on `.theme-dark` / `.theme-light`
(0,1,0), a theme that writes `body { --x: ... }` wins only by coming later in the cascade, and
`.theme-dark { --x: ... }` beats any `body` declaration. HakDoc must use the same selectors for its defaults or
themes will lose or win in the wrong places (inferred from the cascade rules).

353 of the 1053 resolve to different values in dark and light (verified: live); they are marked `*` below.

### 11.2 Properties set from JavaScript (verified: js; first three also verified: live on `body.style`)

On `body`: `--zoom-factor`, `--font-text-size` (base font size setting), `--indent-size` (tab size),
`--font-interface-override`, `--font-text-override`, `--font-monospace-override`, `--font-print-override`
(font settings), `--accent-h`, `--accent-s`, `--accent-l`, `--text-on-accent` (accent colour setting),
`--safe-area-inset-top|right|bottom|left`, `--keyboard-height` (mobile).
On individual elements: `--animation-dur` (tab strip), `--dropdown-fitted-width` (select), `--slider-fill-ratio`
(range input), `--canvas-color`, `--canvas-node-width|height`, `--findbar-height`, `--zoom-multiplier`,
`--annotation-color`, `--bases-table-row-height`.

The font stacks are layered: `--font-interface` = `--font-interface-override`, then `--font-interface-theme`, then
`--font-default` (same pattern for `--font-text` and `--font-monospace`). Themes set the `-theme` level, the user's
font setting writes the `-override` level (verified: live from the resolved values).

### 11.3 What themes actually override (Minimal 9.1.4, verified: css)

Minimal declares 238 of the app's variables and adds 174 of its own. Ranked by number of declarations:

1. Accent and the eight named colours, re-declared per colour scheme preset: `--accent-h`, `--accent-s`,
   `--accent-l`, `--color-red|orange|yellow|green|cyan|blue|purple|pink` and their `-rgb` twins (19-30 each).
2. Tabs: `--tab-outline-width`, `--tab-outline-color`, `--tab-radius`, `--tab-radius-active`, `--tab-curve`,
   `--tab-background-active`, `--tab-container-background`, `--tab-text-color*`, `--tab-stacked-*`.
3. Surfaces and text: `--background-primary`, `--background-primary-alt`, `--background-secondary`,
   `--background-secondary-alt`, `--background-modifier-*` (hover, border, form-field, cover, box-shadow),
   `--text-normal`, `--text-muted`, `--text-faint`, `--text-accent`, `--text-selection`, `--text-on-accent`,
   `--interactive-normal`, `--interactive-hover`, `--interactive-accent`, `--divider-color`.
4. Chrome: `--titlebar-background[-focused]`, `--titlebar-text-color[-focused]`, `--ribbon-background[-collapsed]`,
   `--ribbon-width`, `--status-bar-*`, `--header-height`, `--file-margins`, `--icon-color*`, `--icon-opacity`,
   `--nav-item-*`, `--vault-profile-color*`, `--modal-border-*`, `--prompt-border-*`, `--sidebar-tab-*`.
5. Content: `--h1..6-size|weight|color|style|variant`, `--link-*`, `--tag-*`, `--checkbox-*`, `--table-*`,
   `--code-*`, `--callout-*`, `--blockquote-*`, `--embed-*`, `--list-*`, `--inline-title-*`, `--metadata-*`,
   `--line-height-normal`, `--p-spacing`, `--heading-spacing`.

Minimal mostly maps the app's tokens onto its own small palette (`--bg1..3`, `--tx1..4`, `--ui1..3`, `--hl1..2`,
`--ax1..3`, `--base-h|s|l|d`) and then reads app tokens in its rules. The app tokens it reads most:
`--text-normal`, `--text-muted`, `--text-faint`, `--background-modifier-border`, `--size-4-2`,
`--background-secondary`, `--background-primary`, `--background-modifier-hover`, `--cursor`, `--border-width`,
`--header-height`. A token HakDoc leaves undefined makes such a rule fall back silently, so the whole catalogue
should exist even where HakDoc's own CSS does not need it.

Classes Minimal selects most (also present in the app; counts are selector occurrences): `theme-light` 224,
`theme-dark` 175, `mod-primary-split` 136, `markdown-source-view` 124, `markdown-preview-view` 122,
`workspace-tab-header` 112, `mod-root` 91, `mod-cm6` 85, `mod-top` 84, `mod-primary` 82,
`workspace-tab-header-container` 82, `workspace-ribbon` 70, `is-active` 70, `workspace-tabs` 62,
`is-readable-line-width` 61, `is-mobile` 58, `cm-contentContainer` 50, `mod-secondary-split` 42, `is-collapsed` 39,
`is-live-preview` 38, `status-bar` 37, `markdown-rendered` 36, `workspace-leaf-content` 36,
`is-hidden-frameless` 36, `workspace-tab-header-container-inner` 34, `markdown-preview-sizer` 34,
`workspace-tab-header-inner` 30, `cm-content` 29, `workspace-split` 29, `is-focused` 29. This list is the
priority order for getting the shell right.

### 11.4 Catalogue of names and value kinds

Legend: "length" includes percentages and `calc()` lengths; `*` value differs between dark and light defaults; `†` Minimal re-declares it; `ᵐ` the default differs on
mobile. "r,g,b triplet" means comma-separated numbers meant for `rgba(var(--x), a)` (one name, `--interactive-accent-hsl`, holds h, s, l instead). Kinds were assigned by name pattern and resolved default value by script, then spot-checked; treat a kind as a strong hint, not as a guarantee. Default values are in
`.research/dom/css-vars.json` (per name: declaring selectors, raw declared values, resolved values for desktop
dark, desktop light, phone dark, phone light, tablet dark), not here.

#### Color scales & accent (39)

- **accent** — number: `--accent-h`†; length: `--accent-s`† `--accent-l`†
- **color** — color: `--color-red`\*† `--color-orange`\*† `--color-yellow`\*† `--color-green`\*† `--color-cyan`\*† `--color-blue`\*† `--color-purple`\*† `--color-pink`\*† `--color-accent` `--color-accent-1`\* `--color-accent-2`\* `--color-accent-hsl`; r,g,b triplet: `--color-red-rgb`\*† `--color-orange-rgb`\*† `--color-yellow-rgb`\*† `--color-green-rgb`\*† `--color-cyan-rgb`\*† `--color-blue-rgb`\*† `--color-purple-rgb`\*† `--color-pink-rgb`\*†
- **color-base** — color: `--color-base-00`\* `--color-base-05`\* `--color-base-10`\* `--color-base-20`\* `--color-base-25`\* `--color-base-30`\* `--color-base-35`\* `--color-base-40`\* `--color-base-50`\* `--color-base-60`\* `--color-base-70`\* `--color-base-100`\*
- **mono** — color: `--mono-0`\* `--mono-100`\*; r,g,b triplet: `--mono-rgb-0`\* `--mono-rgb-100`\*

#### Semantic colors, surfaces, shadows (75)

- **background** — color: `--background-primary`\*† `--background-primary-alt`\*† `--background-secondary`\*† `--background-secondary-alt`\*†
- **background-modifier** — color: `--background-modifier-hover`\*† `--background-modifier-active-hover`\*† `--background-modifier-border`\*† `--background-modifier-border-hover`\*† `--background-modifier-border-focus`\*† `--background-modifier-error`\* `--background-modifier-warning`\* `--background-modifier-error-hover`\* `--background-modifier-warning-hover`\* `--background-modifier-success`\*† `--background-modifier-message`ᵐ `--background-modifier-form-field`\*† `--background-modifier-form-field-hover`\* `--background-modifier-cover`\*†; r,g,b triplet: `--background-modifier-error-rgb`\* `--background-modifier-success-rgb`\*; shadow: `--background-modifier-box-shadow`\*†
- **blur** — color: `--blur-background`\*; number: `--blur-opacity-s` `--blur-opacity-m` `--blur-brightness` `--blur-saturation`; length: `--blur-radius-s` `--blur-radius-m` `--blur-radius-l`; image / mask / filter: `--blur-s` `--blur-m` `--blur-l`
- **border** — length: `--border-width`†ᵐ
- **caret** — color: `--caret-color`\*
- **divider** — color: `--divider-color`\*† `--divider-color-hover`\*; length: `--divider-width`†ᵐ `--divider-width-hover` `--divider-vertical-height`
- **icon** — color: `--icon-color`\*† `--icon-color-hover`\*† `--icon-color-active`\*† `--icon-color-focused`\*†
- **interactive** — color: `--interactive-normal`\*† `--interactive-hover`\*† `--interactive-accent`\*† `--interactive-accent-hover`†; r,g,b triplet: `--interactive-accent-hsl`
- **nav** — color: `--nav-heading-color`\* `--nav-heading-color-hover`\* `--nav-heading-color-collapsed`\* `--nav-heading-color-collapsed-hover`\*
- **raised** — color: `--raised-background`\*† `--raised-mask-background`\*; image / mask / filter: `--raised-blur` `--raised-mask`; shadow: `--raised-shadow`\*†; keyword: `--raised-mask-display` `--raised-mask-composite`; length: `--raised-mask-border-width`†
- **shadow** — shadow: `--shadow-edges`\* `--shadow-xs`\* `--shadow-s`\* `--shadow-l`\*
- **text** — color: `--text-normal`\*† `--text-muted`\*† `--text-faint`\*† `--text-on-accent`† `--text-on-accent-inverted`† `--text-error`\*† `--text-warning`\* `--text-success`\* `--text-selection`\*† `--text-accent`\*† `--text-accent-hover`\*†

#### Typography & document metrics (60)

- **bold** — number: `--bold-modifier`; color: `--bold-color`; font-weight: `--bold-weight`
- **direction** — keyword: `--direction`
- **file** — length: `--file-line-width` `--file-folding-offset` `--file-margins-x`ᵐ `--file-margins-y`†ᵐ; length list / shorthand: `--file-margins`†ᵐ
- **font** — font stack: `--font-default` `--font-monospace-default` `--font-interface-override` `--font-interface-theme` `--font-interface` `--font-text-override` `--font-text-theme` `--font-text` `--font-print-override` `--font-print` `--font-monospace-override` `--font-monospace-theme` `--font-monospace` `--font-mermaid`; length: `--font-text-size` `--font-preferred-size`ᵐ
- **font (sizes)** — length: `--font-smallest` `--font-smaller` `--font-small` `--font-ui-smaller`†ᵐ `--font-ui-small`ᵐ `--font-ui-medium`†ᵐ `--font-ui-large`ᵐ
- **font (weights)** — font-weight: `--font-weight` `--font-thin` `--font-extralight` `--font-light` `--font-normal` `--font-medium` `--font-semibold` `--font-bold`† `--font-extrabold` `--font-black`
- **heading** — length: `--heading-spacing`†
- **indent** — number: `--indent-size`; length: `--indent-unit`
- **indentation** — length: `--indentation-guide-width`ᵐ `--indentation-guide-width-active`†ᵐ `--indentation-guide-editing-indent` `--indentation-guide-reading-indent` `--indentation-guide-source-indent`; color: `--indentation-guide-color`\*† `--indentation-guide-color-active`\*†
- **italic** — color: `--italic-color`; font-weight: `--italic-weight`
- **line-height** — number: `--line-height-normal`† `--line-height-tight`
- **p** — length: `--p-spacing`† `--p-spacing-empty`
- **preferred** — number: `--preferred-text-scale`
- **zoom** — number: `--zoom-factor`

#### Spacing, radius, layers, motion, cursor, scrollbar (71)

- **anim** — time / easing: `--anim-duration-none` `--anim-duration-superfast` `--anim-duration-fast` `--anim-duration-moderate` `--anim-duration-slow` `--anim-motion-smooth` `--anim-motion-delay` `--anim-motion-jumpy` `--anim-motion-swing` `--anim-motion-spring`
- **clickable** — length: `--clickable-icon-radius`ᵐ
- **corner** — keyword: `--corner-shape`
- **cursor** — keyword: `--cursor`ᵐ `--cursor-link`
- **header** — length: `--header-height`†
- **input** — length: `--input-height`†ᵐ
- **layer** — number: `--layer-cover` `--layer-sidedock` `--layer-status-bar` `--layer-popover` `--layer-slides` `--layer-modal` `--layer-notice` `--layer-menu` `--layer-tooltip` `--layer-dragged-item`
- **radius** — length: `--radius-s` `--radius-m` `--radius-l` `--radius-xl`ᵐ
- **safe-area** — length: `--safe-area-inline-start` `--safe-area-inline-end` `--safe-area-inset-top`ᵐ `--safe-area-inset-bottom`ᵐ `--safe-area-inset-left` `--safe-area-inset-right`
- **scrollbar** — length: `--scrollbar-width` `--scrollbar-height` `--scrollbar-border-width` `--scrollbar-radius` `--scrollbar-native-width`; color: `--scrollbar-active-thumb-bg`\*† `--scrollbar-bg`† `--scrollbar-thumb-bg`†
- **size** — length: `--size-2-1` `--size-2-2` `--size-2-3` `--size-4-1` `--size-4-2` `--size-4-3` `--size-4-4` `--size-4-5` `--size-4-6` `--size-4-8` `--size-4-9` `--size-4-10` `--size-4-12` `--size-4-16` `--size-4-18`
- **touch** — length: `--touch-size-xxs` `--touch-size-xs` `--touch-size-s` `--touch-size-m` `--touch-size-l` `--touch-size-xl` `--touch-radius-xxs` `--touch-radius-xs` `--touch-radius-s` `--touch-radius-m` `--touch-radius-l` `--touch-radius-xl`

#### Workspace chrome tokens (158)

- **autoscroll** — length: `--autoscroll-padding`ᵐ
- **drag** — color: `--drag-ghost-background` `--drag-ghost-text-color` `--drag-item-background`\*; shadow: `--drag-item-shadow`\*
- **frame** — length: `--frame-ribbon-left`ᵐ `--frame-ribbon-right` `--frame-left-space`ᵐ `--frame-right-space`
- **keyboard** — length: `--keyboard-height`; color: `--keyboard-background`ᵐ
- **mobile-sidebar** — length: `--mobile-sidebar-width`ᵐ `--mobile-sidebar-width-pinned`ᵐ `--mobile-sidebar-min-width`ᵐ `--mobile-sidebar-max-width`ᵐ `--mobile-sidebar-radius`ᵐ; color: `--mobile-sidebar-background`†ᵐ
- **mobile-toolbar** — length: `--mobile-toolbar-height`ᵐ
- **nav** — length: `--nav-item-size`ᵐ `--nav-item-radius`ᵐ `--nav-item-margin-bottom`ᵐ `--nav-item-children-padding-start` `--nav-item-children-margin-start` `--nav-indentation-guide-width`ᵐ `--nav-tag-radius`; color: `--nav-item-color`\*† `--nav-item-color-hover`\*† `--nav-item-color-active`\*† `--nav-item-color-selected`\*† `--nav-item-color-highlighted`\* `--nav-item-background-hover`\*† `--nav-item-background-active`\*† `--nav-item-background-selected` `--nav-indentation-guide-color`\*† `--nav-collapse-icon-color`\*† `--nav-collapse-icon-color-collapsed`\*† `--nav-tag-background` `--nav-tag-color`\* `--nav-tag-color-hover`\* `--nav-tag-color-active`\*; length list / shorthand: `--nav-item-padding`ᵐ `--nav-item-parent-padding`ᵐ; font-weight: `--nav-item-weight` `--nav-item-weight-hover` `--nav-item-weight-active` `--nav-heading-weight` `--nav-heading-weight-hover` `--nav-tag-weight`; keyword: `--nav-item-white-space`†
- **navbar** — length: `--navbar-bottom-offset`ᵐ `--navbar-height`ᵐ `--navbar-radius`ᵐ `--navbar-width`ᵐ `--navbar-max-width`ᵐ; keyword: `--navbar-position`ᵐ
- **ribbon** — color: `--ribbon-background`\*† `--ribbon-background-collapsed`\*†; length: `--ribbon-width`†ᵐ; length list / shorthand: `--ribbon-padding`
- **search** — color: `--search-clear-button-color`\* `--search-icon-color`\* `--search-result-background`\*†; length: `--search-clear-button-size`ᵐ `--search-icon-size`ᵐ `--search-input-radius`; keyword: `--search-input-corner-shape`
- **sidebar** — length: `--sidebar-markdown-font-size`ᵐ `--sidebar-left-toggle-inner-width` `--sidebar-right-toggle-inner-width` `--sidebar-left-toggle-inner-width-open` `--sidebar-right-toggle-inner-width-open`; keyword: `--sidebar-tab-text-display`†; color: `--sidebar-tab-container-background`\*†
- **status-bar** — color: `--status-bar-background`\*† `--status-bar-border-color`\*† `--status-bar-text-color`\*; length: `--status-bar-border-width`†ᵐ `--status-bar-font-size`ᵐ `--status-bar-radius`†; keyword: `--status-bar-position`†
- **system** — color: `--system-status-background`ᵐ
- **tab** — color: `--tab-background`† `--tab-background-hover` `--tab-background-active`\*† `--tab-inner-background` `--tab-inner-background-hover`\* `--tab-inner-background-active` `--tab-inner-border-color` `--tab-inner-border-color-hover` `--tab-inner-border-color-active` `--tab-text-color`\*† `--tab-text-color-active`\*† `--tab-text-color-focused`\*† `--tab-text-color-focused-active`\*† `--tab-text-color-focused-highlighted`\* `--tab-text-color-focused-active-current`\*† `--tab-container-background`\*† `--tab-divider-color`\*† `--tab-outline-color`\*† `--tab-outline-color-hover` `--tab-switcher-background`\*; length: `--tab-inner-border-width` `--tab-font-size`ᵐ `--tab-container-padding-start` `--tab-container-padding-end` `--tab-outline-width`†ᵐ `--tab-curve`† `--tab-radius`† `--tab-radius-active`† `--tab-width` `--tab-max-width` `--tab-switcher-preview-radius`ᵐ `--tab-stacked-pane-width` `--tab-stacked-header-width` `--tab-stacked-font-size`ᵐ; font-weight: `--tab-font-weight` `--tab-stacked-font-weight`; keyword: `--tab-corner-shape` `--tab-switcher-preview-corner-shape` `--tab-stacked-text-align`† `--tab-stacked-text-transform`† `--tab-stacked-text-writing-mode`; image / mask / filter: `--tab-switcher-menubar-background`\*; shadow: `--tab-switcher-preview-background-shadow` `--tab-switcher-preview-shadow`\* `--tab-switcher-preview-shadow-active` `--tab-stacked-shadow`
- **titlebar** — color: `--titlebar-background`\*† `--titlebar-background-focused`\*† `--titlebar-border-color`\* `--titlebar-text-color`\*† `--titlebar-text-color-focused`\*†; length: `--titlebar-border-width` `--titlebar-height`; font-weight: `--titlebar-text-weight`
- **toolbar** — length: `--toolbar-option-width`ᵐ
- **traffic** — length: `--traffic-lights-offset-x` `--traffic-lights-offset-y`
- **vault** — keyword: `--vault-profile-display` `--vault-profile-actions-display`; number: `--vault-profile-order`; length: `--vault-profile-font-size`ᵐ `--vault-profile-radius`; font-weight: `--vault-profile-font-weight`; color: `--vault-profile-color`\*† `--vault-profile-color-hover`\*†
- **view** — length: `--view-header-height`ᵐ `--view-header-action-radius`ᵐ `--view-bottom-spacing`ᵐ `--view-top-spacing-markdown`ᵐ `--view-top-spacing`ᵐ `--view-header-top-offset`ᵐ; number: `--view-bottom-fade-opacity`ᵐ `--view-top-fade-opacity`ᵐ; image / mask / filter: `--view-bottom-fade-mask`ᵐ `--view-top-fade-mask`ᵐ; keyword: `--view-header-position`ᵐ
- **workspace** — color: `--workspace-background-translucent`\*†

#### Markdown content tokens (296)

- **blockquote** — length: `--blockquote-border-thickness`†; color: `--blockquote-border-color`\*† `--blockquote-color`† `--blockquote-background-color`; keyword: `--blockquote-font-style`
- **callout** — length: `--callout-border-width`† `--callout-radius` `--callout-title-padding` `--callout-title-size`† `--callout-content-padding`; number: `--callout-border-opacity`†; length list / shorthand: `--callout-padding`; keyword: `--callout-blend-mode`\*†; color: `--callout-title-color` `--callout-content-background` `--callout-bug`\* `--callout-default`\* `--callout-error`\* `--callout-example`\* `--callout-fail`\* `--callout-important`\* `--callout-info`\* `--callout-question`\* `--callout-success`\* `--callout-summary`\* `--callout-tip`\* `--callout-todo`\* `--callout-warning`\* `--callout-quote`; font-weight: `--callout-title-weight`
- **checkbox** — length: `--checkbox-radius`† `--checkbox-size`†ᵐ `--checkbox-margin-inline-start`; color: `--checkbox-marker-color`\*† `--checkbox-color`\*† `--checkbox-color-hover` `--checkbox-border-color`\* `--checkbox-border-color-hover`\*
- **checklist** — keyword: `--checklist-done-decoration`†; color: `--checklist-done-color`\*†
- **code** — keyword: `--code-white-space`†; length: `--code-border-width` `--code-radius` `--code-size`; color: `--code-border-color`\* `--code-bracket-background`\* `--code-background`\*† `--code-normal`\*† `--code-comment`\* `--code-function`\* `--code-important`\* `--code-keyword`\* `--code-operator`\* `--code-property`\* `--code-punctuation`\* `--code-string`\* `--code-tag`\* `--code-value`\*
- **collapse** — color: `--collapse-icon-color`\*† `--collapse-icon-color-collapsed`\*
- **embed** — length: `--embed-max-height`† `--embed-canvas-max-height` `--embed-actions-padding`ᵐ `--embed-actions-radius`ᵐ `--embed-action-radius`ᵐ; color: `--embed-background`† `--embed-actions-background`\* `--embed-action-color`\*; length list / shorthand: `--embed-border-start`\*† `--embed-border-end` `--embed-border-top` `--embed-border-bottom` `--embed-padding`†; keyword: `--embed-font-style` `--embed-actions-corner-shape`ᵐ; image / mask / filter: `--embed-actions-blur`; shadow: `--embed-actions-shadow`ᵐ `--embed-block-shadow-hover`\*†
- **footnote** — color: `--footnote-divider-color-active` `--footnote-divider-color`\* `--footnote-id-color-no-occurrences`\* `--footnote-id-color`\* `--footnote-input-background-active`\* `--footnote-input-background`; length: `--footnote-divider-width`ᵐ `--footnote-gap` `--footnote-padding-block` `--footnote-padding-inline` `--footnote-radius` `--footnote-size`; keyword: `--footnote-id-delimiter`; number: `--footnote-line-height`
- **h1..h6** — font-weight: `--h1-weight`† `--h2-weight`† `--h3-weight`† `--h4-weight`† `--h5-weight`† `--h6-weight`†; color: `--h1-color`† `--h2-color`† `--h3-color`† `--h4-color`† `--h5-color`† `--h6-color`†; font stack: `--h1-font` `--h2-font` `--h3-font` `--h4-font` `--h5-font` `--h6-font`; length: `--h1-letter-spacing` `--h2-letter-spacing` `--h3-letter-spacing` `--h4-letter-spacing` `--h5-letter-spacing` `--h6-letter-spacing` `--h1-size`† `--h2-size`† `--h3-size`† `--h4-size`† `--h5-size`† `--h6-size`†; number: `--h1-line-height` `--h2-line-height` `--h3-line-height` `--h4-line-height` `--h5-line-height` `--h6-line-height`; keyword: `--h1-style`† `--h2-style`† `--h3-style`† `--h4-style`† `--h5-style`† `--h6-style`† `--h1-variant`† `--h2-variant`† `--h3-variant`† `--h4-variant`† `--h5-variant`† `--h6-variant`†
- **heading** — color: `--heading-formatting`\*
- **highlight** — number: `--highlight-opacity`; color: `--highlight-background`\* `--highlight-background-red`\* `--highlight-background-orange`\* `--highlight-background-yellow`\* `--highlight-background-green`\* `--highlight-background-blue`\* `--highlight-background-purple`\*; keyword: `--highlight-mix-blend-mode`\*
- **hr** — color: `--hr-color`\*; length: `--hr-thickness`
- **image** — length: `--image-radius`†
- **inline-title** — color: `--inline-title-color`; font stack: `--inline-title-font`; number: `--inline-title-line-height`; length: `--inline-title-size` `--inline-title-margin-bottom`†; keyword: `--inline-title-style` `--inline-title-variant`; font-weight: `--inline-title-weight`
- **link** — color: `--link-color`\*† `--link-color-hover`\* `--link-external-color`\* `--link-external-color-hover`\* `--link-unresolved-color`\* `--link-unresolved-decoration-color`\*†; keyword: `--link-decoration`† `--link-decoration-hover` `--link-external-decoration`† `--link-external-decoration-hover` `--link-external-filter` `--link-unresolved-filter` `--link-unresolved-decoration-style`†; length: `--link-decoration-thickness`; font-weight: `--link-weight`; number: `--link-unresolved-opacity`†
- **list** — length: `--list-indent`† `--list-indent-editing` `--list-indent-source` `--list-spacing`† `--list-bullet-radius` `--list-bullet-size` `--list-bullet-end-padding`; color: `--list-marker-color`\*† `--list-marker-color-hover`\* `--list-marker-color-collapsed`\*; length list / shorthand: `--list-bullet-border`; keyword: `--list-bullet-transform` `--list-numbered-style`
- **mermaid** — color: `--mermaid-background`\* `--mermaid-text-color`\* `--mermaid-muted-color`\* `--mermaid-line-color`\* `--mermaid-surface`\* `--mermaid-surface-alt`\* `--mermaid-border-color`\* `--mermaid-accent`\* `--mermaid-critical`\* `--mermaid-error`\* `--mermaid-color-1`\* `--mermaid-color-2`\* `--mermaid-color-3`\* `--mermaid-color-4`\* `--mermaid-color-5`\* `--mermaid-color-6`\* `--mermaid-color-7`\* `--mermaid-color-8`\*; length: `--mermaid-radius`; font-weight: `--mermaid-title-weight` `--mermaid-heading-weight` `--mermaid-bold-weight`
- **pdf** — color: `--pdf-background`\* `--pdf-page-background`\* `--pdf-sidebar-background`\*; shadow: `--pdf-shadow`\*† `--pdf-spread-shadow` `--pdf-thumbnail-shadow`\*†
- **pele** — color: `--pele-bg`\* `--pele-fg`\* `--pele-muted`\* `--pele-line`\* `--pele-surface`\* `--pele-surface-alt`\* `--pele-border`\* `--pele-accent`\* `--pele-critical`\* `--pele-error`\* `--pele-series-1`\* `--pele-series-2`\* `--pele-series-3`\* `--pele-series-4`\* `--pele-series-5`\* `--pele-series-6`\* `--pele-series-7`\* `--pele-series-8`\*; font stack: `--pele-font` `--pele-font-mono`; length: `--pele-radius`; font-weight: `--pele-title-weight` `--pele-heading-weight` `--pele-bold-weight`; keyword: `--pele-zoom-cursor`ᵐ
- **table** — color: `--table-background` `--table-border-color`\* `--table-header-background` `--table-header-background-hover` `--table-header-border-color`\* `--table-header-color`\* `--table-text-color` `--table-column-alt-background`† `--table-row-background-hover`† `--table-row-alt-background`† `--table-row-alt-background-hover`† `--table-selection`† `--table-selection-border-color`\*† `--table-drag-handle-background` `--table-drag-handle-background-active`\*† `--table-drag-handle-color`\* `--table-drag-handle-color-active`† `--table-add-button-background` `--table-add-button-border-color`\*; length: `--table-border-width`† `--table-header-border-width`† `--table-header-size`†ᵐ `--table-text-size`†ᵐ `--table-column-min-width` `--table-column-max-width` `--table-column-first-border-width`† `--table-column-last-border-width`† `--table-row-last-border-width`† `--table-selection-border-width`† `--table-selection-border-radius`† `--table-drop-indicator-half-width` `--table-add-button-border-width`†; keyword: `--table-white-space`† `--table-selection-blend-mode`\* `--table-cell-vertical-alignment`; font stack: `--table-header-font`; font-weight: `--table-header-weight`; number: `--table-line-height`
- **tag** — length: `--tag-size`† `--tag-border-width`† `--tag-padding-x`† `--tag-padding-y`† `--tag-radius`; color: `--tag-color`\*† `--tag-color-hover`\*† `--tag-background`\*† `--tag-background-hover`\*† `--tag-border-color`\*† `--tag-border-color-hover`\*†; keyword: `--tag-decoration` `--tag-decoration-hover` `--tag-corner-shape`; font-weight: `--tag-weight`

#### Control & form tokens (165)

- **button** — length: `--button-radius`ᵐ; keyword: `--button-corner-shape` `--button-transition`ᵐ
- **dropdown** — color: `--dropdown-background`\* `--dropdown-background-hover`\* `--dropdown-icon-background`; keyword: `--dropdown-background-blend-mode` `--dropdown-background-position`ᵐ `--dropdown-text-align` `--dropdown-transition`ᵐ; length: `--dropdown-background-size` `--dropdown-icon-width` `--dropdown-icon-inset`ᵐ `--dropdown-padding-start`ᵐ `--dropdown-padding-end`ᵐ; length list / shorthand: `--dropdown-padding`ᵐ
- **flair** — color: `--flair-background`\* `--flair-color`\*
- **icon** — length: `--icon-size`ᵐ `--icon-stroke` `--icon-xs`ᵐ `--icon-s`ᵐ `--icon-m`ᵐ `--icon-l`ᵐ `--icon-xl` `--icon-xs-stroke-width` `--icon-s-stroke-width` `--icon-m-stroke-width` `--icon-l-stroke-width` `--icon-xl-stroke-width`; number: `--icon-opacity`†ᵐ `--icon-opacity-hover`ᵐ `--icon-opacity-active`
- **input** — length list / shorthand: `--input-padding`ᵐ; length: `--input-radius`ᵐ `--input-border-width`ᵐ `--input-border-width-focus` `--input-icon-inset`; keyword: `--input-corner-shape` `--input-transition`ᵐ; font-weight: `--input-font-weight`ᵐ; color: `--input-placeholder-color`\* `--input-date-separator`\*; shadow: `--input-shadow`† `--input-shadow-hover`
- **metadata** — color: `--metadata-background` `--metadata-border-color`\* `--metadata-divider-color`\* `--metadata-divider-color-hover` `--metadata-divider-color-focus` `--metadata-property-background` `--metadata-property-background-hover` `--metadata-property-background-active`\* `--metadata-label-background` `--metadata-label-background-hover` `--metadata-label-background-active`\*† `--metadata-label-text-color`\* `--metadata-label-text-color-hover`\* `--metadata-input-text-color`\* `--metadata-input-background` `--metadata-input-background-hover` `--metadata-input-background-active`\*†; length: `--metadata-display-reading` `--metadata-display-editing` `--metadata-max-width` `--metadata-border-radius` `--metadata-border-width` `--metadata-divider-width`† `--metadata-gap`† `--metadata-property-padding` `--metadata-property-radius` `--metadata-property-radius-hover` `--metadata-property-radius-focus` `--metadata-label-font-size`† `--metadata-label-width`†ᵐ `--metadata-input-height`ᵐ `--metadata-input-font-size`† `--metadata-sidebar-label-font-size`ᵐ `--metadata-sidebar-input-font-size`ᵐ; length list / shorthand: `--metadata-padding` `--metadata-input-padding`; keyword: `--metadata-property-corner-shape` `--metadata-property-corner-shape-hover` `--metadata-property-corner-shape-focus`; shadow: `--metadata-property-box-shadow-hover`\* `--metadata-property-box-shadow-focus`\* `--metadata-property-box-shadow`ᵐ; font stack: `--metadata-label-font` `--metadata-input-font`; font-weight: `--metadata-label-font-weight`; number: `--metadata-input-longtext-lines`
- **pill** — color: `--pill-color`\* `--pill-color-hover`\* `--pill-color-remove`\* `--pill-color-remove-hover`\* `--pill-background` `--pill-background-hover` `--pill-border-color`\* `--pill-border-color-hover`\*; keyword: `--pill-decoration` `--pill-decoration-hover`; length: `--pill-border-width`ᵐ `--pill-padding-x` `--pill-padding-y` `--pill-radius` `--pill-focus-width` `--pill-focus-left-adjust`; font-weight: `--pill-weight`
- **setting** — color: `--setting-group-heading-color`\* `--setting-items-background`\*† `--setting-items-border-color`\* `--setting-items-divider-color`\* `--setting-item-name-color`\*; length: `--setting-group-heading-size`ᵐ `--setting-group-max-width` `--setting-items-padding-x` `--setting-items-padding-y` `--setting-items-radius`ᵐ `--setting-items-border-width`† `--setting-items-divider-width` `--setting-item-name-size`ᵐ; font-weight: `--setting-group-heading-weight` `--setting-item-name-weight`
- **settings** — color: `--settings-background`\*
- **slider** — length: `--slider-thumb-border-width`ᵐ `--slider-thumb-height`ᵐ `--slider-thumb-width`ᵐ `--slider-thumb-height-active`ᵐ `--slider-thumb-width-active`ᵐ `--slider-thumb-y`ᵐ `--slider-thumb-y-active`ᵐ `--slider-thumb-radius`ᵐ `--slider-s-thumb-size` `--slider-track-height`ᵐ `--slider-value-font-size`ᵐ; color: `--slider-thumb-border-color`\* `--slider-thumb-background` `--slider-thumb-background-hover` `--slider-fill-background`\* `--slider-track-background`\*; shadow: `--slider-thumb-shadow` `--slider-thumb-shadow-hover` `--slider-thumb-shadow-active` `--slider-thumb-shadow-focus`\*; keyword: `--slider-s-thumb-position`; font-weight: `--slider-value-font-weight`ᵐ; number: `--slider-thumb-opacity-active`
- **swatch** — length: `--swatch-radius`ᵐ `--swatch-height`ᵐ `--swatch-width`ᵐ; shadow: `--swatch-shadow`\*
- **textarea** — length: `--textarea-radius`ᵐ; length list / shorthand: `--textarea-padding`ᵐ
- **toggle** — length: `--toggle-border-width` `--toggle-width`ᵐ `--toggle-radius`ᵐ `--toggle-thumb-radius`ᵐ `--toggle-thumb-height`ᵐ `--toggle-thumb-width` `--toggle-s-border-width` `--toggle-s-width` `--toggle-s-thumb-height` `--toggle-s-thumb-width`; color: `--toggle-thumb-color`†; number: `--toggle-thumb-opacity-active`

#### Overlay tokens (modal, prompt, menu, notice, tooltip, popover) (72)

- **dialog** — length: `--dialog-width` `--dialog-max-width` `--dialog-max-height`
- **hotkey** — length: `--hotkey-radius` `--hotkey-font-size`ᵐ; keyword: `--hotkey-corner-shape`; font stack: `--hotkey-font`; color: `--hotkey-background`\*
- **lightbox** — color: `--lightbox-background` `--lightbox-titlebar-color`; keyword: `--lightbox-titlebar-display`
- **menu** — length: `--menu-padding` `--menu-radius` `--menu-border-width`ᵐ `--menu-divider-width`ᵐ; shadow: `--menu-shadow`\*; keyword: `--menu-corner-shape` `--menu-backdrop-filter`ᵐ; color: `--menu-background`\* `--menu-border-color`\* `--menu-divider-color`ᵐ; image / mask / filter: `--menu-scroll-mask`ᵐ
- **modal** — color: `--modal-background`\* `--modal-sidebar-background`\* `--modal-border-color`\*†; length: `--modal-width` `--modal-header-height` `--modal-height` `--modal-max-width` `--modal-max-height` `--modal-max-width-narrow` `--modal-border-width`†ᵐ `--modal-radius`ᵐ `--modal-community-sidebar-width`ᵐ; shadow: `--modal-shadow`
- **notice** — keyword: `--notice-corner-shape`; color: `--notice-background`ᵐ `--notice-color`; length: `--notice-font-size`ᵐ `--notice-max-width` `--notice-radius`; font-weight: `--notice-font-weight`; number: `--notice-line-height`; length list / shorthand: `--notice-padding` `--notice-border`; shadow: `--notice-shadow`\*
- **popover** — length: `--popover-width` `--popover-height` `--popover-max-height` `--popover-pdf-width` `--popover-pdf-height` `--popover-font-size`ᵐ
- **prompt** — color: `--prompt-background`\* `--prompt-border-color`\*†; keyword: `--prompt-backdrop-filter`ᵐ; length: `--prompt-input-height`ᵐ `--prompt-width` `--prompt-max-width` `--prompt-max-height` `--prompt-border-width`†ᵐ
- **suggestion** — color: `--suggestion-background`\*; keyword: `--suggestion-backdrop-filter`ᵐ
- **tooltip** — keyword: `--tooltip-corner-shape`; color: `--tooltip-background`ᵐ `--tooltip-color`; length: `--tooltip-font-size`ᵐ `--tooltip-max-width` `--tooltip-radius`; font-weight: `--tooltip-font-weight`; number: `--tooltip-line-height`; length list / shorthand: `--tooltip-padding`; shadow: `--tooltip-shadow`\*

#### Feature tokens (graph, canvas, bases, sync) (112)

- **bases** — length: `--bases-header-border-width`†ᵐ `--bases-header-height`ᵐ `--bases-header-padding-start`† `--bases-header-padding-end`† `--bases-embed-border-width`†ᵐ `--bases-embed-border-radius`†ᵐ `--bases-filter-menu-width` `--bases-group-heading-property-size`ᵐ `--bases-group-heading-value-size` `--bases-table-container-border-width`ᵐ `--bases-table-container-border-radius` `--bases-table-column-border-width`†ᵐ `--bases-table-group-gap` `--bases-table-row-border-width`†ᵐ `--bases-table-row-height` `--bases-table-font-size`† `--bases-table-cell-radius-active` `--bases-table-cell-radius-focus` `--bases-cards-border-width`ᵐ `--bases-cards-font-size` `--bases-cards-radius` `--bases-kanban-container-gap` `--bases-kanban-container-padding` `--bases-kanban-column-radius` `--bases-kanban-card-radius` `--bases-embed-width`†ᵐ; keyword: `--bases-toolbar-label-display` `--bases-toolbar-badge-display` `--bases-group-heading-property-display` `--bases-table-header-icon-display` `--bases-cards-corner-shape` `--bases-kanban-card-corner-shape` `--bases-embed-transform`†ᵐ; color: `--bases-embed-border-color`\* `--bases-filter-input-background`\* `--bases-group-heading-property-color`\* `--bases-table-group-background`\*† `--bases-table-header-color`\* `--bases-table-header-background`\* `--bases-table-header-background-hover`\* `--bases-table-summary-background`\* `--bases-table-summary-background-hover`\* `--bases-table-border-color`\* `--bases-table-row-background-hover` `--bases-table-cell-background-active`\* `--bases-table-cell-background-disabled`\* `--bases-table-cell-background-selected` `--bases-cards-background`\* `--bases-cards-container-background` `--bases-cards-cover-background`\* `--bases-kanban-container-background` `--bases-kanban-column-background`\* `--bases-kanban-column-header-background` `--bases-kanban-card-background`\* `--bases-kanban-cover-background`\*; font-weight: `--bases-group-heading-property-weight` `--bases-group-heading-value-weight` `--bases-table-header-weight`; image / mask / filter: `--bases-table-header-sort-mask`; number: `--bases-table-column-max-width` `--bases-table-column-min-width` `--bases-cards-line-height` `--bases-cards-scale`ᵐ `--bases-kanban-line-height`; shadow: `--bases-table-cell-shadow-active`\* `--bases-table-cell-shadow-focus`\* `--bases-cards-shadow-hover`\* `--bases-cards-shadow`\* `--bases-kanban-column-box-shadow` `--bases-kanban-card-shadow`\* `--bases-kanban-card-shadow-hover`\* `--bases-kanban-card-shadow-focus`\*
- **canvas** — color: `--canvas-background`\* `--canvas-card-label-color`\* `--canvas-color-1`\* `--canvas-color-2`\* `--canvas-color-3`\* `--canvas-color-4`\* `--canvas-color-5`\* `--canvas-color-6`\* `--canvas-dot-pattern`\*† `--canvas-color`\*; length: `--canvas-controls-radius`ᵐ `--canvas-controls-icon-size`ᵐ `--canvas-controls-icon-stroke`ᵐ
- **file** — font stack: `--file-header-font`; length: `--file-header-font-size`ᵐ `--file-header-justify`ᵐ; font-weight: `--file-header-font-weight`; color: `--file-header-background`\* `--file-header-background-focused`\*; length list / shorthand: `--file-header-border`ᵐ
- **graph** — length: `--graph-controls-width`; color: `--graph-text`\* `--graph-line`\* `--graph-node`\* `--graph-node-unresolved`\* `--graph-node-focused`\* `--graph-node-tag`\* `--graph-node-attachment`\*
- **inset** — length: `--inset-start` `--inset-end`
- **scroll** — image / mask / filter: `--scroll-mask-small`ᵐ
- **sync** — color: `--sync-avatar-color-current-user` `--sync-avatar-color-1`\* `--sync-avatar-color-2`\* `--sync-avatar-color-3`\* `--sync-avatar-color-4`\* `--sync-avatar-color-5`\* `--sync-avatar-color-6`\* `--sync-avatar-color-7`\* `--sync-avatar-color-8`\*

#### Misc (5)

- **color** — color: `--color-secondary-2`\* `--color-secondary-3`\* `--color-secondary-4`\* `--color-secondary-5`\* `--color-secondary-6`\*

### 11.5 Component-scoped properties (declared on a component selector, not on `body`) (verified: css)

`--callout-color`, `--callout-icon` (`.callout`, per type; section 5.2), `--list-padding-inline-start`,
`--list-marker-space` (`.markdown-source-view`), `--table-drag-handle-size` (`.cm-table-widget`),
`--text-color` (`button` variants), `--slider-fill-position` (range input), `--modal-sidebar-inset`,
`--setting-group-center-offset`, `--modal-header-inset-top` (settings modal), `--pill-corner-shape` (tag pills),
`--lightbox-close-top`, `--lightbox-close-size`, `--scroll-fade-offset-left`, `--scroll-fade-offset-right` (`.mod-fade`), `--icon-color-focus` (mobile chrome
buttons), `--nav-height`, `--content-height` (mobile onboarding), `--prompt-top`,
`--hidden-nav-offset`, `--hidden-nav-navbar-transform`, `--raised` (mobile), `--no-tooltip`, and feature-specific
ones for canvas (`--resizer-size`, `--shadow-stationary`, `--shadow-drag`, `--shadow-border-accent`,
`--shadow-border-themed[-inset]`, `--zoom-multiplier`), bases (`--bases-view-padding`,
`--bases-table-cell-edge-padding`, `--bases-embed-padding`, `--bases-embed-height`,
`--bases-property-menu-item-radius`, `--filter-card-padding`) and math (`--mjx-strike`, `--pele-zoom-top|right`).

## 12. Icons

Resolver behaviour, `getIcon(id)` (verified: js, confirmed live for every branch):

1. `id` starts with `lucide-`: strip the prefix and look the rest up in the bundled Lucide set. Miss returns `null`.
2. Otherwise, an icon registered with `addIcon(id, svgContent)`: the result is an `svg` with only
   `viewBox="0 0 100 100"` and the given content as inner markup. No stroke or fill attributes are added, so the
   content must carry its own (`fill="currentColor"` is the usual choice).
3. Otherwise, one of the app's own ids (list below): standard 24-unit stroked `svg`.
4. Otherwise, map a legacy alias to its target, then try the name as a bare Lucide name (`search` behaves as
   `lucide-search`). Miss returns `null`.

Every returned element is a fresh clone with classes `svg-icon` plus the resolved id (for branch 4 that is
`lucide-<name>`, not the id that was asked for). Lucide and app icons carry `xmlns`, `width="24"`, `height="24"`,
`viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`, `stroke-width="2"`, `stroke-linecap="round"`,
`stroke-linejoin="round"`. Ids are case-sensitive.

`setIcon(parent, id)`: if the parent's first child is already an `svg` with class `id`, nothing happens; otherwise
the first child (even a text node) is removed and the new icon appended. An unknown id therefore empties the first
child and adds nothing. `removeIcon(id)` unregisters an `addIcon` id. `getIconIds()` returns Lucide ids with the
`lucide-` prefix, then `addIcon` ids, then the app's own ids; aliases are not listed (1935 + 0 + 44 on a clean
vault).

Lucide coverage (verified: live list against the public `lucide-static` 1.95.0 package): 1919 of the 1935 names
exist there under the same name, 6 more only as aliases (`calendar-x2`, `file-x2`, `grid-2x-2`, `grid-3x-3`,
`grid-3x-2`, `user-x2`), and 10 need manual mapping (`github`, plus irregular spellings such as `columns-3cog`,
`link-2off`, `map-pin-xinside`). The app's set still contains old Lucide names that plugins and callouts use
(`edit`, `edit-3`, `more-vertical`, `more-horizontal`, `check-circle-2`, `alert-triangle`, `check-square`,
`plus-circle`, `x-square`, `code-2`, `sort-asc`, `layout`, `columns`, `wand-2`, `box-select`, `terminal-square`,
`download-cloud`, `play-circle`, `stop-circle`, `file-audio`, `trash-2`, `pen-line`, `square-pen`). The full id list
is `.research/dom/icon-ids-all.json`; the coverage diff is `.research/dom/icon-lucide-coverage.json`.

App-specific ids that are not Lucide (44) (verified: live `getIconIds()`). HakDoc needs its own drawing for each,
24-unit grid, stroke style:

| Group | Ids |
|---|---|
| Workspace chrome | `sidebar-toggle-button-icon` (two shapes with classes `sidebar-toggle-icon-outer`, `sidebar-toggle-icon-inner`), `sidebar-left`, `sidebar-right`, `tabs`, `tab-frame`, `right-triangle` (the fold arrow used by every tree and heading), `left-arrow`, `right-arrow`, `vault`, `open-vault`, `help`, `keyboard-toggle` |
| Links and files | `link`, `link-glyph`, `broken-link`, `links-coming-in`, `links-going-out`, `sheets-in-box`, `star-list` |
| Editor toolbar glyphs | `bracket-glyph`, `box-glyph`, `heading-glyph`, `question-mark-glyph`, `dice-glyph`, `dice`, `uppercase-lowercase-a`, `check-small` |
| Status | `refresh-cw-off`, `sync-small`, `paused`, `experiment`, `discord` |
| Canvas | `stack-horizontal`, `stack-vertical`, `stretch-horizontal`, `stretch-vertical`, `distribute-space-horizontal`, `distribute-space-vertical`, `zoom-to-selection`, `create-group`, `snap-to-object`, `line-horizontal`, `aspect-ratio`, `rectangle-vertical-double` |

Legacy aliases (152 keys) (verified: live, each key passed to `getIcon` and the resulting class recorded in
`.research/dom/icon-aliases-observed.json`). 22 map to the app-specific ids above under the same name, 2
(`discord-filled`, `experiment-filled`) resolve to nothing, and 128 map to Lucide names:

`create-new`→`edit`, `trash`→`trash-2`, `search`→`search`, `document`→`file`, `folder`→`folder-open`,
`pencil`→`edit-3`, `three-horizontal-bars`→`menu`, `dot-network`→`git-fork`, `audio-file`→`file-audio`,
`image-file`→`image`, `pdf-file`→`file-text`, `gear`→`settings`, `documents`→`files`, `blocks`→`layout-list`,
`go-to-file`→`file-input`, `presentation`→`monitor`, `cross-in-box`→`x-square`, `microphone`→`mic`,
`microphone-filled`→`mic`, `two-columns`→`columns`, `popup-open`→`arrow-up-right`, `checkmark`→`check`,
`hashtag`→`hash`, `left-arrow-with-tail`→`arrow-left`, `right-arrow-with-tail`→`arrow-right`,
`up-arrow-with-tail`→`arrow-up`, `down-arrow-with-tail`→`arrow-down`, `lines-of-text`→`align-left`,
`vertical-three-dots`→`more-vertical`, `pin`→`pin`, `magnifying-glass`→`search`, `info`→`info`,
`horizontal-split`→`separator-horizontal`, `vertical-split`→`separator-vertical`,
`calendar-with-checkmark`→`calendar-check`, `folder-minus`→`folder-minus`, `up-and-down-arrows`→`move-vertical`,
`cross`→`x`, `any-key`→`plus-circle`, `reset`→`rotate-ccw`, `star`→`star`, `crossed-star`→`star-off`,
`filled-pin`→`pin`, `enter`→`log-in`, `paper-plane`→`send`, `bullet-list`→`list`,
`expand-vertically`→`move-vertical`, `languages`→`languages`, `switch`→`repeat`, `pane-layout`→`layout`,
`install`→`download-cloud`, `sync`→`refresh-cw`, `check-in-circle`→`check-circle-2`, `forward-arrow`→`forward`,
`stacked-levels`→`folder-tree`, `note-glyph`→`sticky-note`, `tag-glyph`→`tag`, `price-tag-glyph`→`tag`,
`bold-glyph`→`bold`, `italic-glyph`→`italic`, `strikethrough-glyph`→`strikethrough`,
`highlight-glyph`→`highlighter`, `code-glyph`→`code-2`, `quote-glyph`→`quote`, `bullet-list-glyph`→`list`,
`number-list-glyph`→`list-ordered`, `checkbox-glyph`→`check-square`, `undo-glyph`→`undo-2`, `redo-glyph`→`redo-2`,
`up-chevron-glyph`→`chevron-up`, `down-chevron-glyph`→`chevron-down`, `left-chevron-glyph`→`chevron-left`,
`right-chevron-glyph`→`chevron-right`, `percent-sign-glyph`→`percent`, `keyboard-glyph`→`keyboard`,
`double-up-arrow-glyph`→`chevrons-up`, `double-down-arrow-glyph`→`chevrons-down`, `image-glyph`→`paperclip`,
`wrench-screwdriver-glyph`→`wrench`, `clock`→`clock`, `plus-with-circle`→`plus-circle`,
`minus-with-circle`→`minus-circle`, `indent-glyph`→`indent`, `unindent-glyph`→`outdent`, `fullscreen`→`maximize`,
`exit-fullscreen`→`minimize`, `cloud`→`cloud`, `run-command`→`terminal`, `compress-glyph`→`minimize-2`,
`enlarge-glyph`→`maximize-2`, `scissors-glyph`→`scissors`, `up-curly-arrow-glyph`→`corner-right-up`,
`down-curly-arrow-glyph`→`corner-right-down`, `plus-minus-glyph`→`diff`, `add-note-glyph`→`file-plus`,
`duplicate-glyph`→`copy`, `clock-glyph`→`clock`, `calendar-glyph`→`calendar-days`,
`command-glyph`→`terminal-square`, `file-explorer-glyph`→`files`, `graph-glyph`→`git-fork`,
`import-glyph`→`download`, `navigate-glyph`→`navigation`, `open-elsewhere-glyph`→`arrow-up-right`,
`presentation-glyph`→`monitor`, `paper-plane-glyph`→`send`, `restore-file-glyph`→`rotate-ccw`,
`search-glyph`→`search`, `star-glyph`→`star`, `play-audio-glyph`→`play-circle`, `stop-audio-glyph`→`stop-circle`,
`tomorrow-glyph`→`calendar-plus`, `wand-glyph`→`wand`, `workspace-glyph`→`layout`,
`yesterday-glyph`→`calendar-minus`, `merge-files-glyph`→`git-merge`, `merge-files`→`git-merge`,
`two-blank-pages`→`copy`, `scissors`→`scissors`, `paste`→`clipboard-check`, `paste-text`→`clipboard-type`,
`split`→`git-branch-plus`, `select-all-text`→`box-select`, `wand`→`wand-2`, `github-glyph`→`file-code`,
`reading-glasses`→`glasses`, `user-manual-filled`→`book-open`, `chat-bubbles-filled`→`message-circle`.

Because of alias lookup order, `folder` returns the open-folder icon and `link`, `help`, `dice` return the app's
own drawings, not the Lucide icons of the same name; `lucide-link`, `lucide-folder` return the Lucide ones.

Icon sizing is CSS-only (verified: live): icons render at `--icon-size` (16 px desktop, 20 px mobile) with stroke
from `--icon-stroke`; size steps `--icon-xs|s|m|l|xl` each have a matching `--icon-*-stroke-width`.

## 13. Measurements (verified: live unless noted)

Desktop: window 1440x900, device pixel ratio 2, macOS, base font size 16, zoom 1. All values CSS pixels.

| What | Value | Token that holds it |
|---|---|---|
| Left / right sidebar default width | 300 / 300 | workspace layout (`width` of the side splits), not a CSS token |
| Ribbon width | 44 | `--ribbon-width` |
| Ribbon button | 28 x 24, icon 16, corner radius 8 | |
| Top tab row height | 40 | `--header-height` |
| Tab header (root) | width 200, max 320; inner height 29; title 13 px | `--tab-width`, `--tab-max-width` |
| Sidebar tab header | 28 x 25, icon only | |
| View header height | 38 (title 13 px) | |
| Status bar | height 27, font 12 px, floats bottom-right, top-left radius 8 | `--status-bar-font-size` |
| Resize handle thickness | 3 (hit area), divider line 1 | `--divider-width`, `--divider-width-hover` |
| Tree row | height 25, font 13 px, vertical padding 4, corner radius 8 | `--nav-item-size`, `--nav-item-padding` |
| Tree indent per level | 17 (12 margin + 4 padding + 1 guide line) (inferred from rows at depth 0 and 2) | `--nav-item-children-margin-start`, `--nav-item-children-padding-start` |
| Fold arrow | 10 x 10 | |
| Nav header (pane toolbar) | height 40, buttons 28 x 24 | |
| Vault profile row | height 42 | |
| UI font sizes | 12 / 13 / 15 / 20 (smaller / small / medium / large); `body` 15 px | `--font-ui-smaller|small|medium|large` |
| Note text | 16 px, line height 1.5 (24 px) | `--font-text-size`, `--line-height-normal` |
| Readable line width | 700 | `--file-line-width` |
| Editor padding | 32 on all sides | `--file-margins` |
| Heading sizes h1..h6 | 1.618, 1.462, 1.318, 1.188, 1.076, 1 em; h1 weight 700, line height 1.2 | `--h1-size` ... `--h6-size` |
| Inline title | same size and weight as h1 | `--inline-title-size` |
| Inline code, tag | 0.875 em; tag pill radius 2 em | `--code-size`, `--tag-size`, `--tag-radius` |
| Paragraph spacing / heading spacing | 1 rem / 2.5 rem | `--p-spacing`, `--heading-spacing` |
| Radius scale s / m / l / xl | 4 / 8 / 12 / 24 | `--radius-*` |
| Spacing scale | `--size-2-N` = 2N px (N 1..3), `--size-4-N` = 4N px (N 1..18, not all N exist) | |
| Icon size / stroke | 16 / 2 (xs 14, l 18 at 1.75, xl 32 at 1.25) | `--icon-*` |
| Modal | 90vw x 85vh, max 1100 x 1000, narrow max 800 | `--modal-*` |
| Prompt | width 700, max 80vw, max height 70vh | `--prompt-*` |
| Confirm dialog | width 560, max 80vw, max height 85vh | `--dialog-*` |
| Hover popover | 450 x 400, max height 95vh | `--popover-*` |
| Tooltip / notice max width | 300 / 300 | |
| Input height | 30 | `--input-height` |
| Toggle | 44 wide, thumb 26 x 16 | `--toggle-*` |
| Stacked tabs | header strip 40, pane width 700 | `--tab-stacked-*` |
| Motion | 0.14 s / 0.3 s / 0.56 s (fast / moderate / slow) | `--anim-duration-*` |
| Stacking order | cover 5, sidedock 10, status bar 15, popover 30, slides 45, modal 50, notice 60, menu 65, tooltip 70, dragged item 80 | `--layer-*` |

Mobile emulation (phone 390x844, tablet 1024x768; safe-area insets emulated as 59 top / 34 bottom):

| What | Phone | Tablet |
|---|---|---|
| Phone / tablet threshold | below 600 in either dimension | at least 600 in both |
| UI font medium / icon size | 16 / 20 | 16 / 20 |
| Touch size scale | 24, 30, 40, 44, 52 (`--touch-size-xxs..l`) | same |
| View header height | 44, fixed, floating | 52, in flow |
| Top tab row | hidden | 40 |
| Bottom navbar | 52 high, max 316 wide, pill, floats 32 above the bottom edge | not shown |
| Editing toolbar | 44 high, buttons 40 wide | 44 high, buttons 50 wide |
| Editor padding | 24 left/right, 8 bottom, top clears the floating header | 8 x 24 |
| Drawer width | 84vw clamped to 300..450 (measured 328) | 450 floating, inset 16; 350 when pinned |
| Drawer ribbon strip | not shown | 60 |
| Tree row padding | 8 vertical | 6 vertical |
| Input height / toggle | 44 / 52 x 30 | same |
| Modal radius / settings group radius | 30 / 30; phone modal is full width, attached to the bottom | 30 / 30; modal 90vw x 85vh |
| Hairline width | 0.5 | 1 |
| `--cursor` | `pointer` (desktop: `default`) | `pointer` |

## 14. Version drift and compatibility aliases

Themes in the wild target several app versions. The "1.15.1" column is verified live. The "older" column has two
evidence levels: **css** means the 1.15.1 base stylesheet or Minimal still carries selectors for that name;
**recalled** means it is the author's recollection of earlier releases and was not observed in this study, so
check it against an old theme before relying on it. All recommendations are inferred.

| Area | 1.15.1 | Older shape | Evidence for older | Recommendation |
|---|---|---|---|---|
| Ribbon | `.workspace-ribbon.side-dock-ribbon.mod-primary` | `.workspace-ribbon.mod-left` | recalled (0 hits in base CSS, bundle and Minimal) | emit both `mod-primary mod-left` |
| Sidebars | `mod-primary-split mod-left-split` / `mod-secondary-split mod-right-split` | `mod-left-split` / `mod-right-split` alone | css (the app still sets both) | keep both |
| Workspace open flags | `is-primary-sidedock-open is-left-sidedock-open` | `is-left-sidedock-open` alone | css (1 selector in base CSS, 1 in Minimal) | keep both |
| Sidebar toggle | `.sidebar-toggle-button.mod-primary.mod-left` | `.mod-left` / `.mod-right` alone | css | keep both |
| Modal close | `.modal-header-button.mod-raised.clickable-icon`, first child of `.modal` | `.modal-close-button` | css (19 selectors remain; the bundle creates it only for the lightbox) | put both classes on the one button |
| Destructive button | `button.mod-destructive.mod-cta` from `setWarning()` | `button.mod-warning` | css; still used by confirm dialogs | emit `mod-warning` as well |
| Callout colour | `--callout-color` is a full colour | `--callout-color` is an `r, g, b` triplet | recalled (public snippet documentation) | accept both: if the computed value is a bare triplet, wrap it in `rgb()` |
| Modal title | `.modal-header > .modal-title` | `.modal-title` directly in `.modal` | recalled | use the new nesting; plugins reach it through `titleEl` |
| Notice | `.notice > .notice-message` | text directly in `.notice` | recalled | use the new nesting |
| Menu | `.menu > .menu-scroll > .menu-group > .menu-item` | `.menu > .menu-item` | recalled | use the new nesting |
| Settings content | `.setting-group > .setting-items > .setting-item` for core tabs | flat `.setting-item` list | verified: plugin tabs still produce the flat list | support both |
| Settings nav item | icon + title + chevron children, `[data-setting-id]` | text-only item | recalled | use the new shape |
| Help / settings buttons | in `.workspace-sidedock-vault-profile` at the bottom of the left sidebar | in `.side-dock-settings` of the ribbon | recalled; the empty `.side-dock-settings` element is still created | keep `.side-dock-settings` in the DOM |
| Status bar | floating strip, bottom-right | full-width bar | recalled | free choice; keep the element and item classes |
| Settings window | separate pop-out window by default on desktop | in-window modal | verified: config `settingsPopoutWindow` switches between them | HakDoc: in-window modal only |

Identifiers that contain the reference app's name are part of the contract and cannot be renamed without losing
compatibility: body class `obsidian-app` (no theme usage found), editor class `cm-s-obsidian` (14 selectors in
Minimal, 168 in the base CSS). The architect should decide whether these count as "interface identifiers" under the
clean-room rule; this document assumes they do.

## 15. Open points

- Windows / Linux title bar and `styled-scrollbars` were not observed live.
- Graph, canvas, bases, PDF, image and audio views are out of scope here; their class names are in
  `css-classes.json` only.
- Drag-and-drop overlays, rename state and linked-pane indicators are known from CSS only.
- The reading view is virtualised; blocks far from the viewport are absent from snapshots. The complete block markup
  was taken from `MarkdownRenderer.render()` output instead, which lacks reading-view-only decorations (`el-*`
  wrappers, bullets, collapse indicators); those were confirmed on the visible part only.
- How `Menu` orders named sections is left to the plugin API researchers.
