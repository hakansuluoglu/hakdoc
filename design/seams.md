# Seams between the client's owners

Seven folders under `web/src/obsidian/` are implemented in parallel: `vault/`, `metadata/`, `ui/`,
`workspace/`, `markdown/`, `editor/`, `plugin/`. They call each other through members that the public
typings do not declare, and `App` constructs objects from all of them. This document is the agreement
on those names, shapes, call orders and DOM boundaries.

- **The types are the source of truth**: `web/src/obsidian/<owner>/internal.ts` (one per owner) and
  `web/src/obsidian/internal.ts` (composition, boot). Where this document and a type disagree, the
  type wins and this document is wrong.
- **Where the shapes come from**: the compat specs. References use these abbreviations:
  PL = [compat/plugin-loader.md](compat/plugin-loader.md), ED = [compat/editor.md](compat/editor.md),
  PS = [compat/plugin-surface.md](compat/plugin-surface.md), DC = [compat/dom-and-css.md](compat/dom-and-css.md),
  VF = [compat/vault-format.md](compat/vault-format.md), MD = [compat/markdown.md](compat/markdown.md),
  GD = [compat/globals-and-dom.md](compat/globals-and-dom.md), ARCH = [architecture.md](architecture.md).
- **"On a plugin load path"** means an acceptance plugin reaches the member before its `onload` has
  settled, so a missing or wrong member fails the load rather than a later feature. The column is
  the union of three sources: the six direct members in PS §4.5, the seams behind the
  `Plugin.addX` / `registerX` methods that PS §4.3 shows on a load path (PL §5.3), and what Kanban's
  `onload` does to the embed registry and the edit component (ED §3.6). It is static inference, as
  in the specs.

## How to use the types

```ts
import type * as O from 'obsidian';
import type * as I from '../internal';          // or '@obsidian/internal'
import { asInternal, anyPhase } from '../internal';

export class ViewRegistry extends Events implements I.ViewRegistry { … }
export class Vault extends Events implements O.Vault, I.VaultInternal, I.VaultBoot { … }

const app = asInternal(this.app);               // O.App → I.AppInternal
const ws = anyPhase(app.workspace);             // rootSplit is `… | null` here
```

- A class implements its interface from the owner's `internal.ts` in addition to the official one,
  and its boot interface (`XBoot`) when it has one.
- Other owners' objects are reached at run time through `app` and typed through these interfaces.
  Never import another owner's new files; importing a class that already exists as a skeleton on
  `v2` (`MarkdownPreviewView`, `MarkdownRenderer`, `WorkspaceLeaf`, …) is fine.
- `asInternal` and `anyPhase` are identity functions, the only run-time code in the seam files.
  `internal.ts` is not part of the `obsidian` module and is never re-exported from `index.ts`.
- A member documented as "observed by name only" has `unknown` parameters of the observed count. It
  must exist with that name and arity; what it does is the owner's call.
- The `XBoot` methods are for `App` alone. Several carry observed names (`plugins.initialize`,
  `internalPlugins.loadPlugin` / `enable`, `hotkeyManager.load`, `metadataTypeManager.load`,
  `metadataCache.initialize`, `workspace.loadLayout`) and therefore exist on the live objects, but
  they are deliberately absent from the types reachable through `AppInternal`: no other owner
  calls them.

## 1. Seams

One row per member the public typings do not declare (plus the few public ones whose type is
narrowed). Generated from the doc comments of the `internal.ts` files; data-shape interfaces
(`VaultConfig`, the event maps, `RibbonItem`, `FoldInfo`, …) are not repeated here. The generator
is not in the repository: after changing an interface, edit the row by hand.
`web/src/obsidian/internal.spec.test.ts` fails when a row and an interface disagree (a member
missing on either side, or a different load-path mark), and it checks the interfaces themselves
against the names and arities written in the compat specs. Consumers lists
the host code that calls the member, then the acceptance plugins named in the specs.

Notation: `app.x.y` is a member reached from the app object; `X#m` is an instance member of class
`X`; `MarkdownPreviewRenderer.m`, `MarkdownView.VIEW_TYPE`, `Editor.commands` and `Keymap.m` are
statics; `ctx.m` is the
post-processor context; `editMode.m` is the edit component (`view.editMode`,
`editor.editorComponent`); `embedByExtension.md(…).m` is the markdown embed object; `Command.m` is a
stored command object. A "name-only" row collects members that were observed by name (and arity)
and nothing else.

<!--GEN:seam-tables-->
### vault/

| Member | Owner | Consumers | Spec | On a plugin load path? |
|---|---|---|---|---|
| `app.vault.adapter.basePath` | vault/ | plugin/ (`loadData`/`saveData`, `loadCSS`, manifests), vault/; plugins: Templater, Kanban | PS §2 | no |
| `app.vault.adapter.fs` | vault/ | plugin/ (`loadData`/`saveData`, `loadCSS`, manifests), vault/; plugins: Templater | PS §2 | no |
| `app.vault.adapter.queuedWrites()` | vault/ | plugin/ (shell status, settings) | seams.md vault contract | no |
| `app.vault.adapter.retryFailed()` | vault/ | plugin/ (shell status, settings) | seams.md vault contract | no |
| `app.vault.adapter.discardQueued()` | vault/ | plugin/ (shell status, settings) | seams.md vault contract | no |
| `app.vault.adapter` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings; plugins: Dataview, Templater, Kanban, Copilot | PL §7.4 | yes — Dataview, Templater, Kanban, Copilot read `vault.adapter` |
| `app.vault.on` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings | PL §6.10 | no |
| `app.vault.config` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings; plugins: Kanban | PL §6.10, ED §3.6 | no |
| `app.vault.fileMap` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings | PL §6.10 | no |
| `app.vault.isOnline` | vault/ | plugin/ (shell status), editor/ | ARCH data flow | no |
| `app.vault.pendingWrites` | vault/ | plugin/ (shell status), editor/ | ARCH data flow | no |
| `app.vault.failedWrites` | vault/ | plugin/ (shell status) | seams.md vault contract | no |
| `app.vault.recentConflicts` | vault/ | plugin/ (shell status), vault/ (`FileManager` notices) | seams.md vault contract | no |
| `app.vault.modify()` | vault/ | editor/ (save with `ifMtime`, conflict choice); plugins: Voice, Templater, Kanban, Copilot | ARCH data flow | no |
| `app.vault.modifyBinary()` | vault/ | editor/, core plugins; plugins: Voice, Copilot | ARCH data flow | no |
| `app.vault.getConfig()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings; plugins: Kanban | PL §6.10, ED §3.6 | no |
| `app.vault.setConfig()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings | PL §6.10 | no |
| `app.vault.setConfigDir()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings | PL §6.10, VF §1.1 | no |
| `app.vault.getConfigFile()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings | PL §6.10 | no |
| `app.vault.readConfigJson()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings | PL §6.10, VF §1.1 | no |
| `app.vault.writeConfigJson()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings | PL §6.10, VF §1.1 | no |
| `app.vault.deleteConfigJson()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings | PL §6.10 | no |
| `app.vault.readPluginData()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings | PL §6.10 | no |
| `app.vault.readJson()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings | PL §6.10 | no |
| `app.vault.writeJson()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings | PL §4.7, §6.10 | no |
| `app.vault.readRaw()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings | PL §6.10 | no |
| `app.vault.exists()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings; plugins: Templater | PL §6.10, PS §4.5 | no |
| `app.vault.getAvailablePath()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings; plugins: Templater | VF §2.7, PS §4.5 | no |
| `app.vault.getAvailablePathForAttachments()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings; plugins: Kanban | VF §2.7, PS §4.5 | no |
| `app.vault.getAbstractFileByPathInsensitive()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings; plugins: Templater | PS §4.5 | no |
| `app.vault.` name-only: `writePluginData()`, `checkPath()` | vault/ | plugin/ (App appearance, managers), editor/, workspace/, settings | PL §6.10 | no |
| `app.fileManager.createNewMarkdownFile()` | vault/ | core plugins; plugins: Kanban | PS §4.5 | yes — Kanban, static inference |
| `app.fileManager.promptForFileDeletion()` | vault/ | core plugins; plugins: Calendar | PL §7.3 | no |
| `app.fileManager.promptForFileRename()` | vault/ | core plugins; plugins: Copilot | conformance report (Copilot 4.2 file menu) | no |
| `app.fileManager.renameFileInBatch()` | vault/ | core plugins (file explorer moves) | HakDoc's own | no |

### metadata/

| Member | Owner | Consumers | Spec | On a plugin load path? |
|---|---|---|---|---|
| `app.metadataCache.on` | metadata/ | core plugins (backlinks, search, graph); plugins: Dataview | PS §4.6 | yes — Dataview triggers its own names |
| `app.metadataCache.getLinkpathDest()` | metadata/ | core plugins (backlinks, search, graph) | MD §6.3 | no |
| `app.metadataCache.getBacklinksForFile()` | metadata/ | core plugins (backlinks, search, graph); plugins: Copilot | PS §4.5 | no |
| `app.metadataCache.isUserIgnored()` | metadata/ | core plugins (backlinks, search, graph); plugins: Copilot | VF §2.1, PS §4.5 | no |
| `app.metadataCache.getFileInfo()` | metadata/ | core plugins (backlinks, search, graph) | VF §4 | no |
| `app.metadataCache.fileCache` | metadata/ | core plugins (backlinks, search, graph); plugins: Tasks | PS §4.5 | no |
| `app.metadataCache.getTags()` | metadata/ | core plugins (backlinks, search, graph); plugins: Copilot | PS §4.5 | no |
| `app.metadataCache.app` | metadata/ | metadata/ | ours | no |
| `app.metadataCache.vault` | metadata/ | metadata/ | ours | no |
| `app.metadataCache.metadataCache` | metadata/ | core plugins (backlinks, search, graph) | MD §6.5, VF §4 | no |
| `app.metadataCache.initialized` | metadata/ | plugin/ (boot, splash), core plugins | ARCH decisions after the foundation stage, 3 | no |
| `app.metadataCache.inProgressTaskCount` | metadata/ | core plugins (search, graph) | ours | no |
| `app.metadataCache.indexProgress` | metadata/ | plugin/ (splash) | ARCH decisions after the foundation stage, 3 | no |
| `app.metadataCache.isCacheClean()` | metadata/ | core plugins (search, graph) | ours | no |
| `app.metadataCache.onCleanCache()` | metadata/ | core plugins (search, graph) | ours | no |
| `app.metadataCache.getCachedFiles()` | metadata/ | core plugins (search, graph) | ours | no |
| `app.metadataCache.getLinkSuggestions()` | metadata/ | editor/ (link suggest), core plugins (switcher) | ours | no |
| `app.metadataCache.getFrontmatterPropertyValuesForKey()` | metadata/ | metadata/ (property widgets), editor/ (properties) | ours | no |
| `app.metadataCache.getAllPropertyInfos()` | metadata/ | metadata/ (`metadataTypeManager.properties`), core plugins (properties) | PL §6.8 | no |
| `app.metadataCache.getFrontmatterTags()` | metadata/ | plugins: Copilot (optional call) | plugins: call site | no |
| `app.metadataTypeManager.on` | metadata/ | editor/ (properties), settings | PL §6.8 | no |
| `app.metadataTypeManager.app` | metadata/ | editor/ (properties), settings | PL §6.8 | no |
| `app.metadataTypeManager.properties` | metadata/ | editor/ (properties), settings | PL §6.8 | no |
| `app.metadataTypeManager.assignedWidgets` | metadata/ | editor/ (properties), settings | PL §6.8 | no |
| `app.metadataTypeManager.registeredTypeWidgets` | metadata/ | editor/ (properties), settings | PL §6.8 | no |
| `app.metadataTypeManager.getAllProperties()` | metadata/ | editor/ (properties), settings; plugins: Tasks | PL §6.8, PS §3.5 | yes — Tasks, inside a try/catch |
| `app.metadataTypeManager.getPropertyInfo()` | metadata/ | editor/ (properties), settings | PL §6.8 | no |
| `app.metadataTypeManager.getAssignedWidget()` | metadata/ | editor/ (properties), settings | PL §6.8 | no |
| `app.metadataTypeManager.getTypeInfo()` | metadata/ | editor/ (properties), settings | PL §6.8 | no |
| `app.metadataTypeManager.setType()` | metadata/ | editor/ (properties), settings; plugins: Tasks | PL §6.8 | yes — Tasks, inside a try/catch |
| `app.metadataTypeManager.unsetType()` | metadata/ | editor/ (properties), settings | PL §6.8 | no |
| `app.metadataTypeManager.save()` | metadata/ | editor/ (properties), settings | VF §1.8 | no |
| `app.metadataTypeManager.` name-only: `getWidget()` | metadata/ | editor/ (properties), settings | PL §6.8 | no |

### ui/

| Member | Owner | Consumers | Spec | On a plugin load path? |
|---|---|---|---|---|
| `Modal#bgEl` | ui/ | ui/, settings | DC §7.1 | no |
| `Modal#headerEl` | ui/ | ui/, settings | DC §7.1 | no |
| `Menu#addSections()` | ui/ | workspace/, editor/ (context menus); plugins: Kanban | ED §3.4 | no |
| `PopoverSuggest#suggestEl` | ui/ | editor/ (`EditorSuggest`); plugins: Kanban | DC §7.3 | yes — Kanban adds a class to it in its suggest's constructor |
| `PopoverSuggest#suggestInnerEl` | ui/ | editor/ (`EditorSuggest`) | ED §4.3 | no |
| `PopoverSuggest#suggestions` | ui/ | editor/ (`EditorSuggest`) | ED §4.3 | no |
| `PopoverSuggest#isOpen` | ui/ | editor/ (`EditorSuggest`) | ED §4.3 | no |
| `PopoverSuggest#reposition()` | ui/ | editor/ (`EditorSuggest`) | ED §4.3 | no |

`MenuItem` also carries `setSubmenu(): Menu` and `submenu: Menu | null` (`MenuItemInternal` in `ui/internal.ts`):
Kanban fills the menu that `item.setSubmenu()` returns and Copilot reads `item.submenu` right after calling it.
Neither is in the compat specs; the shapes come from those two call sites. Not on a plugin load path.

### workspace/

| Member | Owner | Consumers | Spec | On a plugin load path? |
|---|---|---|---|---|
| `app.workspace.leftRibbon.items` | workspace/ | plugin/ (`Plugin.addRibbonIcon`) | PL §5.3 | no |
| `app.workspace.leftRibbon.containerEl` | workspace/ | plugin/ (`Plugin.addRibbonIcon`) | PL §6.11, DC §9 | no |
| `app.workspace.leftRibbon.ribbonItemsEl` | workspace/ | plugin/ (`Plugin.addRibbonIcon`) | PL §6.11 | no |
| `app.workspace.leftRibbon.ribbonSettingEl` | workspace/ | plugin/ (`Plugin.addRibbonIcon`) | PL §6.11 | no |
| `app.workspace.leftRibbon.addRibbonItemButton()` | workspace/ | plugin/ (`Plugin.addRibbonIcon`); plugins: Voice, Templater, Kanban, Copilot | PL §5.3, DC §3.1 | yes — `Plugin.addRibbonIcon`: Voice, Templater, Kanban, Copilot |
| `app.workspace.leftRibbon.removeRibbonAction()` | workspace/ | plugin/ (`Plugin.addRibbonIcon`) | PL §5.3 | no |
| `app.workspace.leftRibbon.makeRibbonItemButton()` | workspace/ | plugin/ (`Plugin.addRibbonIcon`) | PL §6.11 | no |
| `app.workspace.leftRibbon.load()` | workspace/ | plugin/ (`Plugin.addRibbonIcon`) | VF §1.6 | no |
| `app.workspace.leftRibbon.serialize()` | workspace/ | plugin/ (`Plugin.addRibbonIcon`) | VF §1.6 | no |
| `app.workspace.leftRibbon.` name-only: `show()`, `hide()` | workspace/ | plugin/ (`Plugin.addRibbonIcon`) | PL §6.11 | no |
| `WorkspaceLeaf#id` | workspace/ | workspace/, core plugins; plugins: Kanban | PS §5, VF §1.6 | no |
| `WorkspaceLeaf#rebuildView()` | workspace/ | workspace/, core plugins; plugins: Dataview | PS §4.5 probes | no |
| `WorkspaceLeaf#updateHeader()` | workspace/ | workspace/, core plugins | DC §3.3, §3.4 | no |
| `ItemView#headerEl` | workspace/ | editor/ (`MarkdownView`), core plugin views | DC §3.4, ED §3.1 | no |
| `ItemView#titleContainerEl` | workspace/ | editor/ (`MarkdownView`), core plugin views | DC §3.4, ED §3.1 | no |
| `ItemView#titleParentEl` | workspace/ | editor/ (`MarkdownView`), core plugin views | DC §3.4, ED §3.1 | no |
| `ItemView#titleEl` | workspace/ | editor/ (`MarkdownView`), plugin/ (editor-command wrapper), core plugin views | DC §3.4, ED §3.3 | no |
| `ItemView#actionsEl` | workspace/ | editor/ (`MarkdownView`), core plugin views | DC §3.4, ED §3.1 | no |
| `ItemView#backButtonEl` | workspace/ | editor/ (`MarkdownView`), core plugin views | DC §3.4, ED §3.1 | no |
| `ItemView#forwardButtonEl` | workspace/ | editor/ (`MarkdownView`), core plugin views | DC §3.4, ED §3.1 | no |
| `ItemView#moreOptionsButtonEl` | workspace/ | editor/ (`MarkdownView`), core plugin views | DC §3.4, ED §3.1 | no |
| `ItemView#leftSidebarToggleEl` | workspace/ | editor/ (`MarkdownView`), core plugin views | DC §9, ED §3.1 | no |
| `app.workspace.protocolHandler.handlers` | workspace/ | plugin/ (`Plugin.registerObsidianProtocolHandler`, App opening behaviour) | PL §6.11 | no |
| `app.workspace.protocolHandler.register()` | workspace/ | plugin/ (`Plugin.registerObsidianProtocolHandler`, App opening behaviour); plugins: Copilot | PL §5.3 | yes — `Plugin.registerObsidianProtocolHandler`: Copilot |
| `app.workspace.protocolHandler.unregister()` | workspace/ | plugin/ (`Plugin.registerObsidianProtocolHandler`, App opening behaviour) | PL §6.11 | no |
| `app.workspace.protocolHandler.dispatch()` | workspace/ | plugin/ (`Plugin.registerObsidianProtocolHandler`, App opening behaviour) | VF §5.7 | no |
| `app.workspace.on` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §6.11 | yes — 7 plugins subscribe during `onload` |
| `app.workspace.leftRibbon` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §4.1, §6.11 | yes — `addRibbonIcon` |
| `app.workspace.rightRibbon` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | DC §3 | no |
| `app.workspace.floatingSplit` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins; plugins: Kanban | PL §6.11, PS §4.5 | yes — Kanban |
| `app.workspace.activeTabGroup` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §6.11 | no |
| `app.workspace.onLayoutReadyCallbacks` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §4.4 | yes — 7 plugins call `onLayoutReady` in `onload` |
| `app.workspace.layoutReadyCallbacksDone` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §4.4 | no |
| `app.workspace.hoverLinkSources` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §5.3, §6.11 | no |
| `app.workspace.registerHoverLinkSource()` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins; plugins: Kanban | PL §5.3 | yes — Kanban calls it directly in `onload` |
| `app.workspace.unregisterHoverLinkSource()` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins; plugins: Kanban | PL §5.3, PS §4.5 | no |
| `app.workspace.editorExtensions` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins; plugins: Dataview, Tasks, Copilot | PL §5.3, ED §4.2 | yes — `registerEditorExtension`: Dataview, Tasks, Copilot |
| `app.workspace.registerEditorExtension()` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins; plugins: Dataview, Tasks, Copilot | ED §4.2 | yes — `registerEditorExtension`: Dataview, Tasks, Copilot |
| `app.workspace.unregisterEditorExtension()` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | ED §4.2 | no |
| `app.workspace.editorSuggest` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins; plugins: Tasks, Kanban | PL §5.3, ED §4.3 | yes — `registerEditorSuggest`: Tasks, Kanban |
| `app.workspace._activeEditor` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | ED §3.3 | no |
| `app.workspace.unsetActiveEditor()` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | ED §3.3 | no |
| `app.workspace.protocolHandler` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §6.11 | no |
| `app.workspace.protocolHandlers` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §8 | no |
| `app.workspace.registerObsidianProtocolHandler()` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §6.11 | no |
| `app.workspace.unregisterObsidianProtocolHandler()` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §6.11 | no |
| `app.workspace.leftSidebarToggleButtonEl` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | DC §3.2 | no |
| `app.workspace.rightSidebarToggleButtonEl` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | DC §3.2 | no |
| `app.workspace.requestResize` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §6.11 | no |
| `app.workspace.requestActiveLeafEvents` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §4.4, §6.11 | no |
| `app.workspace.requestLayoutChangeEvents` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §4.4, §6.11 | no |
| `app.workspace.iterateCodeMirrors()` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | ED §3.4 | no |
| `app.workspace.setLayout()` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §6.11, VF §1.6 | no |
| `app.workspace.saveLayout()` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §6.11 | no |
| `app.workspace.handleExternalLinkContextMenu()` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins; plugins: Kanban | PS §4.5 | no |
| `app.workspace.` name-only: `requestUpdateLayout`, `recentFileTracker`, `lastActiveFile`, `undoHistory`, `scope`, `mobileFileInfos`, `getActiveFileView()`, `getSideLeaf()`, `getRecentFiles()`, `onLayoutChange()`, `updateLayout()` | workspace/ | plugin/ (`Plugin.registerX`), editor/, markdown/, core plugins | PL §6.11 | no |
| `app.viewRegistry.on` | workspace/ | plugin/ (`Plugin.registerView`/`registerExtensions`), workspace/ (leaves), every registrar | PL §6.7 | no |
| `app.viewRegistry.viewByType` | workspace/ | plugin/ (`Plugin.registerView`/`registerExtensions`), workspace/ (leaves), every registrar | PL §6.7 | no |
| `app.viewRegistry.typeByExtension` | workspace/ | plugin/ (`Plugin.registerView`/`registerExtensions`), workspace/ (leaves), every registrar | PL §6.7 | no |
| `app.viewRegistry.registerView()` | workspace/ | plugin/ (`Plugin.registerView`/`registerExtensions`), workspace/ (leaves), every registrar; plugins: Voice, Calendar, Kanban, Style Settings, Copilot | PL §5.3 | yes — `Plugin.registerView`: Voice, Calendar, Kanban, Style Settings, Copilot |
| `app.viewRegistry.unregisterView()` | workspace/ | plugin/ (`Plugin.registerView`/`registerExtensions`), workspace/ (leaves), every registrar | PL §6.7 | no |
| `app.viewRegistry.registerExtensions()` | workspace/ | plugin/ (`Plugin.registerView`/`registerExtensions`), workspace/ (leaves), every registrar | PL §5.3 | no |
| `app.viewRegistry.unregisterExtensions()` | workspace/ | plugin/ (`Plugin.registerView`/`registerExtensions`), workspace/ (leaves), every registrar | PL §6.7 | no |
| `app.viewRegistry.registerViewWithExtensions()` | workspace/ | plugin/ (`Plugin.registerView`/`registerExtensions`), workspace/ (leaves), every registrar | PL §6.7 | no |
| `app.viewRegistry.getViewCreatorByType()` | workspace/ | plugin/ (`Plugin.registerView`/`registerExtensions`), workspace/ (leaves), every registrar | PL §6.7 | no |
| `app.viewRegistry.getTypeByExtension()` | workspace/ | plugin/ (`Plugin.registerView`/`registerExtensions`), workspace/ (leaves), every registrar | PL §6.7 | no |
| `app.viewRegistry.isExtensionRegistered()` | workspace/ | plugin/ (`Plugin.registerView`/`registerExtensions`), workspace/ (leaves), every registrar | PL §6.7 | no |
| `app.statusBar.containerEl` | workspace/ | plugin/ (`Plugin.addStatusBarItem`) | PL §7.2 | no |
| `app.statusBar.registerStatusBarItem()` | workspace/ | plugin/ (`Plugin.addStatusBarItem`) | PL §5.3 | no |
| `app.dragManager.draggable` | workspace/ | workspace/, editor/ (drop), core plugins; plugins: Kanban | PS §4.5 | no |
| `app.dragManager.dragLink()` | workspace/ | workspace/, editor/ (drop), core plugins; plugins: Copilot | PS §4.5 | no |
| `app.dragManager.onDragStart()` | workspace/ | workspace/, editor/ (drop), core plugins; plugins: Copilot | PS §4.5 | no |
| `app.mobileNavbar.containerEl` | workspace/ | — | DC §9 | no |
| `app.mobileTabSwitcher.containerEl` | workspace/ | — | DC §9 | no |
| `app.mobileQuickActions.containerEl` | workspace/ | — | PL §6.9 | no |

### markdown/

| Member | Owner | Consumers | Spec | On a plugin load path? |
|---|---|---|---|---|
| `ctx.promises` | markdown/ | markdown/, editor/ (Live Preview widgets) | MD §5.2 | no |
| `ctx.el` | markdown/ | markdown/, editor/ (Live Preview widgets) | MD §5.2 | no |
| `ctx.containerEl` | markdown/ | markdown/, editor/ (Live Preview widgets) | MD §5.2 | no |
| `ctx.replace()` | markdown/ | markdown/, editor/ (Live Preview widgets) | MD §5.2 | no |
| `ctx.replaceCode()` | markdown/ | markdown/, editor/ (Live Preview widgets) | MD §5.3 | no |
| `ctx.displayMode` | markdown/ | markdown/, editor/ (Live Preview widgets) | MD §5.2 | no |
| `MarkdownPreviewRenderer.postProcessors` | markdown/ | plugin/ (`Plugin.registerMarkdown…`), editor/ (Live Preview widgets) | MD §5.1 | no |
| `MarkdownPreviewRenderer.codeBlockPostProcessors` | markdown/ | plugin/ (`Plugin.registerMarkdown…`), editor/ (Live Preview widgets) | PL §5.3 | no |
| `MarkdownPreviewRenderer.registerPostProcessor()` | markdown/ | plugin/ (`Plugin.registerMarkdown…`), editor/ (Live Preview widgets); plugins: Dataview | PL §5.3 | yes — `Plugin.registerMarkdownPostProcessor`: Dataview |
| `MarkdownPreviewRenderer.unregisterPostProcessor()` | markdown/ | plugin/ (`Plugin.registerMarkdown…`), editor/ (Live Preview widgets) | PL §5.3 | no |
| `MarkdownPreviewRenderer.registerCodeBlockPostProcessor()` | markdown/ | plugin/ (`Plugin.registerMarkdown…`), editor/ (Live Preview widgets); plugins: Dataview | PL §5.3 | yes — `Plugin.registerMarkdownCodeBlockProcessor`: Dataview |
| `MarkdownPreviewRenderer.unregisterCodeBlockPostProcessor()` | markdown/ | plugin/ (`Plugin.registerMarkdown…`), editor/ (Live Preview widgets) | PL §5.3 | no |
| `MarkdownPreviewRenderer.createCodeBlockPostProcessor()` | markdown/ | plugin/ (`Plugin.registerMarkdown…`), editor/ (Live Preview widgets); plugins: Dataview | PL §5.3, MD §5.3 | yes — `Plugin.registerMarkdownCodeBlockProcessor`: Dataview |
| `MarkdownPreviewRenderer.` name-only: `recyclers`, `registerRecycler()`, `unregisterRecycler()`, `registerDomEvents()`, `belongsToMe()` | markdown/ | plugin/ (`Plugin.registerMarkdown…`), editor/ (Live Preview widgets) | PL Appendix A | no |
| `app.embedRegistry.embedByExtension` | markdown/ | markdown/ (renderer), editor/ (registrar, Live Preview embeds); plugins: Kanban | PL §6.7 | yes — Kanban calls `embedByExtension.md(…)` in `onload` |
| `app.embedRegistry.registerExtension()` | markdown/ | markdown/ (renderer), editor/ (registrar, Live Preview embeds) | PL §6.7 | no |
| `app.embedRegistry.registerExtensions()` | markdown/ | markdown/ (renderer), editor/ (registrar, Live Preview embeds) | PL §6.7 | no |
| `app.embedRegistry.unregisterExtension()` | markdown/ | markdown/ (renderer), editor/ (registrar, Live Preview embeds) | PL §6.7 | no |
| `app.embedRegistry.unregisterExtensions()` | markdown/ | markdown/ (renderer), editor/ (registrar, Live Preview embeds) | PL §6.7 | no |
| `app.embedRegistry.isExtensionRegistered()` | markdown/ | markdown/ (renderer), editor/ (registrar, Live Preview embeds) | PL §6.7 | no |
| `app.embedRegistry.getEmbedCreator()` | markdown/ | markdown/ (renderer), editor/ (registrar, Live Preview embeds) | PL §6.7 | no |
| `MarkdownPreviewView#type` | markdown/ | editor/ (`MarkdownView`) | ED §3.1 | no |
| `MarkdownPreviewView#containerEl` | markdown/ | editor/ (`MarkdownView`) | DC §5 | no |
| `MarkdownPreviewView#docId` | markdown/ | editor/ (`MarkdownView`) | MD §5.2 | no |
| `MarkdownPreviewView#headerEl` | markdown/ | editor/ (`MarkdownView`) | MD §3, DC §5 | no |
| `MarkdownPreviewView#footerEl` | markdown/ | editor/ (`MarkdownView`) | MD §3, DC §5 | no |
| `MarkdownPreviewView#clear()` | markdown/ | editor/ (`MarkdownView`) | MD §5.2 | no |

### editor/

| Member | Owner | Consumers | Spec | On a plugin load path? |
|---|---|---|---|---|
| `app.foldManager.load()` | editor/ | editor/ | ED §4.5 | no |
| `app.foldManager.save()` | editor/ | editor/ | ED §4.5 | no |
| `app.foldManager.loadPath()` | editor/ | editor/ | ED §4.5 | no |
| `app.foldManager.savePath()` | editor/ | editor/ | ED §4.5 | no |
| `Editor#cm` | editor/ | editor/, plugin/ (editor-command wrapper); plugins: Templater | PS §5 | no |
| `Editor#editorComponent` | editor/ | editor/, plugin/ (editor-command wrapper) | ED §2.7 | no |
| `Editor#containerEl` | editor/ | editor/, plugin/ (editor-command wrapper) | ED §2, §2.7 | no |
| `Editor#activeCM` | editor/ | editor/, plugin/ (editor-command wrapper) | ED §2.7 | no |
| `Editor#init()` | editor/ | editor/, plugin/ (editor-command wrapper) | ED §2.7 | no |
| `Editor#coordsAtPos()` | editor/ | editor/, plugin/ (editor-command wrapper) | ED §2.7 | no |
| `Editor#posAtCoords()` | editor/ | editor/, plugin/ (editor-command wrapper) | ED §2.7 | no |
| `Editor#posAtMouse()` | editor/ | editor/, plugin/ (editor-command wrapper) | ED §2.7 | no |
| `Editor#addHighlights()` | editor/ | editor/, plugin/ (editor-command wrapper) | ED §2.7 | no |
| `Editor#removeHighlights()` | editor/ | editor/, plugin/ (editor-command wrapper) | ED §2.7 | no |
| `Editor#hasHighlight()` | editor/ | editor/, plugin/ (editor-command wrapper) | ED §2.7 | no |
| `Editor#insertText()` | editor/ | editor/, plugin/ (editor-command wrapper) | ED §2.7 | no |
| `Editor.commands` | editor/ | editor/ (`Editor#exec`) | ED §2.4, §2.7 | no |
| `editMode.type` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.1 | no |
| `editMode.app` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.6 | no |
| `editMode.owner` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.6 | no |
| `editMode.view` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.editorEl` | editor/ | editor/ (`MarkdownView`, embed, table cells) | DC §5, ED §6 | no |
| `editMode.sizerEl` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.cm` | editor/ | editor/ (`MarkdownView`, embed, table cells); plugins: Kanban | ED §3.6 | no |
| `editMode.editor` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.editorSuggest` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.sourceMode` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.localExtensions` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.requestSaveFolds` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2, §4.5 | no |
| `editMode.file` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.path` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.activeCM` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.get()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.set()` | editor/ | editor/ (`MarkdownView`, embed, table cells); plugins: Kanban | ED §3.6, §4.2 | no |
| `editMode.focus()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.getSelection()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.buildLocalExtensions()` | editor/ | editor/ (`MarkdownView`, embed, table cells); plugins: Kanban | ED §3.6, §4.2 | no |
| `editMode.getLocalExtensions()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2, §4.2 | no |
| `editMode.getDynamicExtensions()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §4.2 | no |
| `editMode.updateOptions()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.toggleSource()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.setCssClass()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.onUpdate()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.4, §3.6 | no |
| `editMode.onMenu()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.4 | no |
| `editMode.onConfigChanged()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.highlightSearchMatches()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.saveHistory()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2, §4.2 | no |
| `editMode.destroy()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.reparent()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `editMode.` name-only: `clipboardManager`, `search`, `cmInit`, `tableCell`, `cursorPopupEl`, `cssClasses`, `parseFrontmatter`, `isScrolling`, `scrollerHeight`, `cleanupFns`, `livePreviewPlugin`, `propertiesExtension`, `requestOnInternalDataChange`, `resetSyntaxHighlighting()`, `reinit()`, `tryCollapseListMarker()`, `tryPasteUrl()` | editor/ | editor/ (`MarkdownView`, embed, table cells) | ED §3.2 | no |
| `MarkdownView#app` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1 | no |
| `MarkdownView#editor` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1 | no |
| `MarkdownView#hoverPopover` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1 | no |
| `MarkdownView#modes` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1, DC §5 | no |
| `MarkdownView#editMode` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1 | no |
| `MarkdownView#previewMode` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1 | no |
| `MarkdownView#sourceMode` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1 | no |
| `MarkdownView#data` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1 | no |
| `MarkdownView#metadataEditor` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1 | no |
| `MarkdownView#inlineTitleEl` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1, DC §5 | no |
| `MarkdownView#backlinksEl` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1, DC §5 | no |
| `MarkdownView#scroll` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1, §3.5 | no |
| `MarkdownView#getState()` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1 | no |
| `MarkdownView#updateOptions()` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1, §4.2 | no |
| `MarkdownView#toggleMode()` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1 | no |
| `MarkdownView#undo()` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1 | no |
| `MarkdownView#redo()` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1 | no |
| `MarkdownView#canShowProperties()` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1 | no |
| `MarkdownView#onInternalDataChange()` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1 | no |
| `MarkdownView#onMarkdownScroll()` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.4 | no |
| `MarkdownView#modeButtonEl` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | DC §3.4, ED §3.1 | no |
| `MarkdownView#` name-only: `showBacklinks`, `rawFrontmatter`, `dirty`, `lastSavedData`, `savePromise`, `isPlaintext`, `fileBeingRenamed`, `initialScope`, `canDropAnywhere` | editor/ | workspace/ (`updateOptions`), plugin/ (editor-command wrapper) | ED §3.1 | no |
| `MarkdownView.VIEW_TYPE` | editor/ | — | ED §3.1 | no |
| `embedByExtension.md(…).app` | editor/ | markdown/ (renderer, through the registry) | ED §3.6 | no |
| `embedByExtension.md(…).containerEl` | editor/ | markdown/ (renderer, through the registry) | ED §3.6, DC §7.8 | no |
| `embedByExtension.md(…).file` | editor/ | markdown/ (renderer, through the registry); plugins: Kanban | ED §3.6 | no |
| `embedByExtension.md(…).state` | editor/ | markdown/ (renderer, through the registry) | ED §3.6 | no |
| `embedByExtension.md(…).hoverPopover` | editor/ | markdown/ (renderer, through the registry) | ED §3.6 | no |
| `embedByExtension.md(…).editable` | editor/ | markdown/ (renderer, through the registry); plugins: Kanban | ED §3.6 | yes — Kanban sets it |
| `embedByExtension.md(…).text` | editor/ | markdown/ (renderer, through the registry) | ED §3.6 | no |
| `embedByExtension.md(…).previewEl` | editor/ | markdown/ (renderer, through the registry) | DC §7.8 | no |
| `embedByExtension.md(…).editorEl` | editor/ | markdown/ (renderer, through the registry) | ED §3.6 | no |
| `embedByExtension.md(…).previewMode` | editor/ | markdown/ (renderer, through the registry) | ED §3.6 | no |
| `embedByExtension.md(…).editMode` | editor/ | markdown/ (renderer, through the registry); plugins: Kanban | ED §3.6 | yes — Kanban takes the class two prototype steps up from it |
| `embedByExtension.md(…).editor` | editor/ | markdown/ (renderer, through the registry) | ED §3.6 | no |
| `embedByExtension.md(…).path` | editor/ | markdown/ (renderer, through the registry) | ED §3.6 | no |
| `embedByExtension.md(…).showEditor()` | editor/ | markdown/ (renderer, through the registry); plugins: Kanban | ED §3.6 | yes — Kanban |
| `embedByExtension.md(…).showPreview()` | editor/ | markdown/ (renderer, through the registry) | ED §3.6 | no |
| `embedByExtension.md(…).destroyEditor()` | editor/ | markdown/ (renderer, through the registry) | ED §3.6 | no |
| `embedByExtension.md(…).set()` | editor/ | markdown/ (renderer, through the registry) | ED §3.6 | no |
| `embedByExtension.md(…).save()` | editor/ | markdown/ (renderer, through the registry) | ED §3.6 | no |
| `embedByExtension.md(…).getMode()` | editor/ | markdown/ (renderer, through the registry) | ED §3.3 | no |
| `embedByExtension.md(…).toggleMode()` | editor/ | markdown/ (renderer, through the registry) | ED §3.6 | no |
| `embedByExtension.md(…).showSearch()` | editor/ | markdown/ (renderer, through the registry) | ED §3.6 | no |
| `embedByExtension.md(…).` name-only: `scroll` | editor/ | markdown/ (renderer, through the registry) | ED §3.6 | no |
| `EditorSuggest#trigger()` | editor/ | editor/ | ED §4.3 | no |
| `EditorSuggest#showSuggestions()` | editor/ | editor/ | ED §4.3 | no |
| `EditorSuggest#updatePosition()` | editor/ | editor/; plugins: Kanban | PS §4.3 | no |
| `app.workspace.editorSuggest.suggests` | editor/ | plugin/ (`Plugin.registerEditorSuggest`), editor/; plugins: Kanban | PS §4.5 | no |
| `app.workspace.editorSuggest.currentSuggest` | editor/ | plugin/ (`Plugin.registerEditorSuggest`), editor/ | PL §6.11, ED §4.3 | no |
| `app.workspace.editorSuggest.addSuggest()` | editor/ | plugin/ (`Plugin.registerEditorSuggest`), editor/; plugins: Tasks, Kanban | PL §5.3 | yes — `Plugin.registerEditorSuggest`: Tasks, Kanban |
| `app.workspace.editorSuggest.removeSuggest()` | editor/ | plugin/ (`Plugin.registerEditorSuggest`), editor/ | ED §4.3 | no |
| `app.workspace.editorSuggest.trigger()` | editor/ | plugin/ (`Plugin.registerEditorSuggest`), editor/ | ED §4.3 | no |
| `app.mobileToolbar.update()` | editor/ | editor/; plugins: Kanban | ED §3.6 | no |
| `app.mobileToolbar.containerEl` | editor/ | editor/ | DC §9 | no |

### plugin/

| Member | Owner | Consumers | Spec | On a plugin load path? |
|---|---|---|---|---|
| `Command.showOnMobileToolbar` | plugin/ | plugin/, core plugins (palette), editor/ (mobile toolbar) | PL §5.4 | no |
| `Command.allowPreview` | plugin/ | plugin/, core plugins (palette), editor/ (mobile toolbar) | PL §5.4, ED §3.3 | no |
| `Command.allowProperties` | plugin/ | plugin/, core plugins (palette), editor/ (mobile toolbar) | PL §5.4, ED §3.3 | no |
| `app.commands.on` | plugin/ | plugin/ (`Plugin.addCommand`, hotkeys), every registrar, core plugins (palette) | PL §6.2 | no |
| `app.commands.app` | plugin/ | plugin/ (`Plugin.addCommand`, hotkeys), every registrar, core plugins (palette) | PL §6.2 | no |
| `app.commands.commands` | plugin/ | plugin/ (`Plugin.addCommand`, hotkeys), every registrar, core plugins (palette) | PL §6.2 | no |
| `app.commands.editorCommands` | plugin/ | plugin/ (`Plugin.addCommand`, hotkeys), every registrar, core plugins (palette) | PL §6.2 | no |
| `app.commands.addCommand()` | plugin/ | plugin/ (`Plugin.addCommand`, hotkeys), every registrar, core plugins (palette); plugins: Voice, Dataview, Calendar, Kanban, Style Settings | PL §5.4 | yes — `Plugin.addCommand`: Voice, Dataview, Calendar, Kanban, Style Settings |
| `app.commands.removeCommand()` | plugin/ | plugin/ (`Plugin.addCommand`, hotkeys), every registrar, core plugins (palette); plugins: Style Settings | PL §6.2 | yes — Style Settings, static inference |
| `app.commands.findCommand()` | plugin/ | plugin/ (`Plugin.addCommand`, hotkeys), every registrar, core plugins (palette) | PL §6.2 | no |
| `app.commands.listCommands()` | plugin/ | plugin/ (`Plugin.addCommand`, hotkeys), every registrar, core plugins (palette) | PL §6.2 | no |
| `app.commands.executeCommandById()` | plugin/ | plugin/ (`Plugin.addCommand`, hotkeys), every registrar, core plugins (palette); plugins: Copilot | PL §6.2 | no |
| `app.commands.executeCommand()` | plugin/ | plugin/ (`Plugin.addCommand`, hotkeys), every registrar, core plugins (palette); plugins: Kanban | PL §6.2, PS §3.6 | no |
| `app.hotkeyManager.defaultKeys` | plugin/ | plugin/ (commands), settings | PL §6.6 | no |
| `app.hotkeyManager.customKeys` | plugin/ | plugin/ (commands), settings | PL §6.6 | no |
| `app.hotkeyManager.getHotkeys()` | plugin/ | plugin/ (commands), settings | PL §6.6 | no |
| `app.hotkeyManager.setHotkeys()` | plugin/ | plugin/ (commands), settings | PL §6.6, VF §1.5 | no |
| `app.hotkeyManager.removeHotkeys()` | plugin/ | plugin/ (commands), settings | PL §6.6 | no |
| `app.hotkeyManager.getDefaultHotkeys()` | plugin/ | plugin/ (commands), settings | PL §6.6 | no |
| `app.hotkeyManager.addDefaultHotkeys()` | plugin/ | plugin/ (commands), settings | PL §5.4 | no |
| `app.hotkeyManager.removeDefaultHotkeys()` | plugin/ | plugin/ (commands), settings | PL §6.2, §6.6 | no |
| `app.hotkeyManager.printHotkeyForCommand()` | plugin/ | plugin/ (commands), settings | PL §6.6 | no |
| `app.hotkeyManager.bake()` | plugin/ | plugin/ (commands), settings | PL §6.6 | no |
| `app.hotkeyManager.save()` | plugin/ | plugin/ (commands), settings | PL §6.6 | no |
| `app.hotkeyManager.onTrigger()` | plugin/ | plugin/ (commands), settings | PL §6.6, §6.12 | no |
| `app.hotkeyManager.` name-only: `baked`, `bakedHotkeys`, `bakedIds` | plugin/ | plugin/ (commands), settings | PL §6.6 | no |
| `Plugin#_lastDataModifiedTime` | plugin/ | plugin/ | PL §4.7 | no |
| `Plugin#settingTab` | plugin/ | plugin/ | PL §5.2 | no |
| `Plugin#_userDisabled` | plugin/ | plugin/ | PL §4.2, §5.3 | no |
| `Plugin#onConfigFileChange` | plugin/ | plugin/ | PL §4.7 | no |
| `Plugin#loadCSS()` | plugin/ | plugin/ | PL §4.5 | no |
| `Plugin#registerCodeMirror()` | plugin/ | plugin/ | PL §5.3 | no |
| `Plugin#registerGlobalFunc()` | plugin/ | plugin/ | PL §5.3 | no |
| `Plugin#registerInstanceFunc()` | plugin/ | plugin/ | PL §5.3 | no |
| `app.plugins.on` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §6.1 | no |
| `app.plugins.app` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §6.1 | no |
| `app.plugins.manifests` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §6.1 | no |
| `app.plugins.plugins` | plugin/ | workspace/ (`loadingPluginId`), settings; plugins: Dataview, Kanban, Style Settings, Copilot | PL §4.3, §6.1 | yes — Kanban, Style Settings, Copilot |
| `app.plugins.enabledPlugins` | plugin/ | workspace/ (`loadingPluginId`), settings; plugins: Kanban | PL §2.3 | no |
| `app.plugins.updates` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §6.1 | no |
| `app.plugins.loadingPluginId` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §4.2, §4.4 | yes — read by the workspace during every `onload` |
| `app.plugins.requestSaveConfig` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §6.1 | no |
| `app.plugins.didChange` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §6.1 | no |
| `app.plugins.autoCheckForUpdates` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §6.1, VF §1.11 | no |
| `app.plugins.lastUpdateCheck` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §6.1, VF §1.11 | no |
| `app.plugins.loadManifests()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §2.2 | no |
| `app.plugins.loadManifest()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §6.1 | no |
| `app.plugins.readManifest()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §2.2 | no |
| `app.plugins.loadPlugin()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §4.2-4.3 | no |
| `app.plugins.unloadPlugin()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §4.2 | no |
| `app.plugins.getPluginFolder()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §6.1 | no |
| `app.plugins.enablePlugin()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §4.2 | no |
| `app.plugins.disablePlugin()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §4.2 | no |
| `app.plugins.enablePluginAndSave()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §4.2 | no |
| `app.plugins.disablePluginAndSave()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §4.2 | no |
| `app.plugins.uninstallPlugin()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §2.5 | no |
| `app.plugins.getPlugin()` | plugin/ | workspace/ (`loadingPluginId`), settings; plugins: Calendar, Kanban | PL §4.2, §6.1 | no |
| `app.plugins.getPluginManifest()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §6.1 | no |
| `app.plugins.saveConfig()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §2.3 | no |
| `app.plugins.isEnabled()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §2.4 | no |
| `app.plugins.setEnable()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §2.4 | no |
| `app.plugins.installPlugin()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §2.5, VF §5.6 | no |
| `app.plugins.checkForUpdates()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §2.5 | no |
| `app.plugins.setAutomaticUpdateCheck()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §6.1 | no |
| `app.plugins.onRaw()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §4.7 | no |
| `app.plugins.` name-only: `clearEnabledPlugins()`, `checkForDeprecations()`, `isDeprecated()`, `writePluginFiles()`, `isInstalled()` | plugin/ | workspace/ (`loadingPluginId`), settings | PL §6.1 | no |
| `app.internalPlugins.plugins[id].instance.id` | plugin/ | core plugins | PL §6.4 | no |
| `app.internalPlugins.plugins[id].instance.name` | plugin/ | core plugins | PL §6.4 | no |
| `app.internalPlugins.plugins[id].instance.description` | plugin/ | core plugins | PL §6.4 | no |
| `app.internalPlugins.plugins[id].instance.defaultOn` | plugin/ | core plugins | PL §6.4 | no |
| `app.internalPlugins.plugins[id].instance.plugin` | plugin/ | core plugins | PL §6.4 | no |
| `app.internalPlugins.plugins[id].instance.options` | plugin/ | core plugins | PL §6.4 | no |
| `app.internalPlugins.plugins[id].instance` | plugin/ | settings | PL §6.4 | no |
| `app.internalPlugins.plugins[id].enabled` | plugin/ | settings; plugins: Calendar, Kanban | PL §6.4 | no |
| `app.internalPlugins.plugins[id].manager` | plugin/ | settings | PL §6.4 | no |
| `app.internalPlugins.plugins[id].app` | plugin/ | settings | PL §6.4 | no |
| `app.internalPlugins.plugins[id].views` | plugin/ | settings | PL §6.4 | no |
| `app.internalPlugins.plugins[id].enable()` | plugin/ | settings | PL §6.4 | no |
| `app.internalPlugins.plugins[id].disable()` | plugin/ | settings | PL §6.4 | no |
| `app.internalPlugins.plugins[id].loadData()` | plugin/ | settings | PL §6.4 | no |
| `app.internalPlugins.plugins[id].saveData()` | plugin/ | settings | PL §6.4 | no |
| `app.internalPlugins.plugins[id].deleteData()` | plugin/ | settings | PL §6.4 | no |
| `app.internalPlugins.plugins[id].` name-only: `commands`, `ribbonItems`, `mobileFileInfo`, `hasStatusBarItem`, `statusBarEl`, `settingTab`, `registerViewType()`, `registerGlobalCommand()`, `registerRibbonItem()`, `registerStatusBarItem()`, `addSettingTab()` | plugin/ | settings | PL §6.4 | no |
| `app.internalPlugins.on` | plugin/ | plugin/ (`Plugin.registerBasesView`), settings | PL §6.4 | no |
| `app.internalPlugins.app` | plugin/ | plugin/ (`Plugin.registerBasesView`), settings | PL §6.4 | no |
| `app.internalPlugins.plugins` | plugin/ | plugin/ (`Plugin.registerBasesView`), settings | PL §6.4 | no |
| `app.internalPlugins.config` | plugin/ | plugin/ (`Plugin.registerBasesView`), settings | PL §6.4 | no |
| `app.internalPlugins.requestSaveConfig` | plugin/ | plugin/ (`Plugin.registerBasesView`), settings | PL §6.4, VF §1.1 | no |
| `app.internalPlugins.getPluginById()` | plugin/ | plugin/ (`Plugin.registerBasesView`), settings; plugins: Calendar, Kanban, Copilot | PL §6.4 | no |
| `app.internalPlugins.getEnabledPluginById()` | plugin/ | plugin/ (`Plugin.registerBasesView`), settings; plugins: Templater | PL §6.4 | no |
| `app.internalPlugins.getEnabledPlugins()` | plugin/ | plugin/ (`Plugin.registerBasesView`), settings | PL §6.4 | no |
| `app.internalPlugins.saveConfig()` | plugin/ | plugin/ (`Plugin.registerBasesView`), settings | PL §6.4, VF §1.3 | no |
| `app.internalPlugins.onRaw()` | plugin/ | plugin/ (`Plugin.registerBasesView`), settings | VF §1.1 | no |
| `SettingTab#setting` | plugin/ | settings | PL §6.3 | no |
| `SettingTab#navEl` | plugin/ | settings | PL §6.3 | no |
| `SettingTab#id` | plugin/ | settings | PL §6.3 | no |
| `SettingTab#name` | plugin/ | settings | PL §6.3 | no |
| `SettingTab#renderTab()` | plugin/ | settings | PL §6.3 | no |
| `SettingTab#getControlBinding()` | plugin/ | settings | PL §6.3 | no |
| `SettingTab#` name-only: `renderedItems`, `getElementForDefinition()`, `getDefinitionForElement()` | plugin/ | settings | PL §6.3 | no |
| `PluginSettingTab#plugin` | plugin/ | settings | PL §6.3 | no |
| `app.setting.isOpen` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | no |
| `app.setting.activeTab` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | no |
| `app.setting.lastTabId` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | no |
| `app.setting.settingTabs` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | no |
| `app.setting.pluginTabs` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | no |
| `app.setting.modalEl` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | no |
| `app.setting.tabContainer` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3, DC §7.4 | no |
| `app.setting.corePluginTabContainer` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | no |
| `app.setting.communityPluginTabContainer` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | no |
| `app.setting.tabHeadersEl` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3, DC §7.4 | no |
| `app.setting.tabContentContainer` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | no |
| `app.setting.open()` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | no |
| `app.setting.close()` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings; plugins: Copilot | PL §6.3 | no |
| `app.setting.openTabById()` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | no |
| `app.setting.openTab()` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | no |
| `app.setting.addSettingTab()` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | yes — `Plugin.addSettingTab`: all eight plugins |
| `app.setting.removeSettingTab()` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | no |
| `app.setting.refreshSearch()` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | no |
| `app.setting.refreshCurrentPage()` | plugin/ | plugin/ (`Plugin.addSettingTab`), settings | PL §6.3 | no |
| `app.customCss.styleEl` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §4.5 | yes — `Plugin.loadCSS` after every `onload` |
| `app.customCss.extraStyleEls` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.theme` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.themes` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.oldThemes` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.snippets` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.enabledSnippets` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5, VF §1.10 | no |
| `app.customCss.disabled` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §2.4 | no |
| `app.customCss.csscache` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.setTheme()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.setCssEnabledStatus()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.loadTheme()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.loadSnippets()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.readThemes()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.readSnippets()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.reloadTheme()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5, VF §1.10 | no |
| `app.customCss.isDarkMode()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5, GD §12.2 | no |
| `app.customCss.getThemeFolder()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.getSnippetsFolder()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.getThemePath()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.getSnippetPath()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.installTheme()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5, VF §5.5 | no |
| `app.customCss.removeTheme()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.isThemeInstalled()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.globallyDisable()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §2.4, §6.5 | no |
| `app.customCss.globallyEnable()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §2.4, §6.5 | no |
| `app.customCss.setTranslucency()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.customCss.` name-only: `updates`, `checkForUpdates()` | plugin/ | plugin/ (`Plugin.loadCSS`, App appearance), settings | PL §6.5 | no |
| `app.cli.handlers` | plugin/ | plugin/ (`Plugin.registerCliHandler`) | PL §6.9 | no |
| `app.cli.registerHandler()` | plugin/ | plugin/ (`Plugin.registerCliHandler`); plugins: Templater | PL §6.9 | yes — `Plugin.registerCliHandler`: Templater |
| `app.cli.unregisterHandler()` | plugin/ | plugin/ (`Plugin.registerCliHandler`) | PL §6.9 | no |
| `app.cli.init()` | plugin/ | plugin/ (`Plugin.registerCliHandler`) | PL §6.9 | no |
| `app.dom.appContainerEl` | plugin/ | workspace/, editor/ (mobile toolbar) | PL §6.9 | no |
| `app.dom.horizontalMainContainerEl` | plugin/ | workspace/, editor/ (mobile toolbar) | PL §6.9 | no |
| `app.dom.workspaceEl` | plugin/ | workspace/, editor/ (mobile toolbar) | PL §6.9 | no |
| `app.dom.statusBarEl` | plugin/ | workspace/, editor/ (mobile toolbar) | PL §6.9 | no |
| `app.appId` | plugin/ | everyone; plugins: Dataview | PL §6.9, VF §1.11 | no |
| `app.isMobile` | plugin/ | everyone; plugins: Dataview, Calendar | PL §6.9, §7.4 | no |
| `app.dom` | plugin/ | everyone | PL §6.9, GD §12.3 | no |
| `app.emulateMobile()` | plugin/ | everyone | PL §6.9, §7.4 | no |
| `app.getTheme()` | plugin/ | everyone | GD §12.2 | no |
| `app.changeTheme()` | plugin/ | everyone | PL §6.9, GD §12.2 | no |
| `app.getAccentColor()` | plugin/ | everyone | PL §6.9 | no |
| `app.setAccentColor()` | plugin/ | everyone | PL §6.9, GD §12.2 | no |
| `app.openWithDefaultApp()` | plugin/ | everyone; plugins: Templater | PS §4.5 | no |
| `app.showInFolder()` | plugin/ | everyone | PL §6.9 | no |
| `app.getObsidianUrl()` | plugin/ | everyone | VF §5.7 | no |
| `app.nextFrame()` | plugin/ | everyone | PL §6.9 | no |
| `app.isVimEnabled()` | plugin/ | everyone | PL §6.9, ED §4.2 | no |
| `app.getBaseFontSize()` | plugin/ | everyone | VF §1.11 | no |
| `app.setBaseFontSize()` | plugin/ | everyone | PL §6.9, GD §12.2 | no |
| `app.` name-only: `title`, `shareReceiver`, `nextFrameEvents`, `nextFrameTimer`, `openHelp()` | plugin/ | everyone | PL §6.9 | no |

### App composition and base/ (base/ was implemented in the previous stage)

| Member | Owner | Consumers | Spec | On a plugin load path? |
|---|---|---|---|---|
| `EventRef.e` | base/ | everyone (`Component.registerEvent`) | PL §5.1 | yes — `Component.registerEvent` calls `ref.e.offref(ref)`: five plugins |
| `EventRef.name` | base/ | everyone (`Component.registerEvent`) | PL §5.1 | no |
| `EventRef.fn` | base/ | everyone (`Component.registerEvent`) | PL §5.1 | no |
| `EventRef.ctx` | base/ | everyone (`Component.registerEvent`) | PL §5.1 | no |
| `Events#_` | base/ | everyone | PL §5.1 | no |
| `Events#tryTrigger()` | base/ | everyone | PL §5.1 | no |
| `Component#_loaded` | base/ | everyone | PL §5.1-5.2 | no |
| `Component#_events` | base/ | everyone | PL §5.1 | no |
| `Component#_children` | base/ | everyone | PL §5.1 | no |
| `Component#registerScopeEvent()` | base/ | ui/ (modals, suggests), editor/ | PL §5.1 | no |
| `KeymapEventHandler.func` | base/ | plugin/ (hotkeys) | PL §6.12 | no |
| `Scope#keys` | base/ | plugin/ (hotkeys), ui/ (modals, suggests); plugins: Kanban | PL §6.12 | yes — Kanban's suggest constructor unregisters every entry of `this.scope.keys`; plugins: call site |
| `Scope#parent` | base/ | plugin/ (hotkeys), ui/ (modals, suggests) | PL §6.12 | no |
| `Scope#handleKey()` | base/ | plugin/ (hotkeys), ui/ (modals, suggests) | PL §6.12 | no |
| `Scope#` name-only: `setTabFocusContainerEl()` | base/ | plugin/ (hotkeys), ui/ (modals, suggests) | PL §6.12 | no |
| `app.keymap.rootScope` | base/ | plugin/ (hotkeys), ui/ (modals, suggests) | PL §6.12 | no |
| `app.keymap.modifiers` | base/ | plugin/ (hotkeys), ui/ (modals, suggests) | PL §6.12 | no |
| `app.keymap.getRootScope()` | base/ | plugin/ (hotkeys), ui/ (modals, suggests) | PL §6.12 | no |
| `app.keymap.hasModifier()` | base/ | plugin/ (hotkeys), ui/ (modals, suggests) | PL §6.12 | no |
| `app.keymap.matchModifiers()` | base/ | plugin/ (hotkeys), ui/ (modals, suggests) | PL §6.12 | no |
| `app.keymap.updateModifiers()` | base/ | plugin/ (hotkeys), ui/ (modals, suggests) | PL §6.12 | no |
| `app.keymap.onKeyEvent()` | base/ | plugin/ (hotkeys), ui/ (modals, suggests) | PL §6.12 | no |
| `app.keymap.` name-only: `windowScopes` | base/ | plugin/ (hotkeys), ui/ (modals, suggests) | PL §6.12 | no |
| `Keymap.isModifier()` | base/ | everyone | PL §6.12 | no |
| `Keymap.isModEvent()` | base/ | everyone; plugins: Tasks, Kanban, Copilot | PL §6.12, PS §3 | no |
| `Keymap.` name-only: `isMatch()`, `getModifiers()`, `compileModifiers()`, `decompileModifiers()`, `isModifierKey()`, `init()`, `global` | base/ | plugin/ (hotkeys), ui/ (modals, suggests) | PL §6.12 | no |
| `app.api` | server/ | everyone | ARCH layout | no |
| `app.events` | server/ | everyone | ARCH data flow | no |
| `app.keymap` | base/ | everyone | PL §6.12 | no |
| `app.scope` | base/ | everyone | PL §6.12 | no |
| `app.vault` | vault/ | everyone | PL §6.10 | yes — all eight plugins |
| `app.fileManager` | vault/ | everyone; plugins: Calendar, Kanban | PS §4.5 | no |
| `app.metadataCache` | metadata/ | everyone; plugins: Copilot | PS §4.5 | no |
| `app.metadataTypeManager` | metadata/ | everyone; plugins: Tasks | PL §6.8 | yes — Tasks, inside a try/catch |
| `app.workspace` | workspace/ | everyone | PL §6.11 | yes — all eight plugins |
| `app.viewRegistry` | workspace/ | everyone | PL §6.7 | yes — `Plugin.registerView` |
| `app.statusBar` | workspace/ | everyone | PL §5.3, §6.9 | no |
| `app.dragManager` | workspace/ | everyone; plugins: Kanban, Copilot | PL §6.9 | no |
| `app.mobileNavbar` | workspace/ | everyone | PL §6.9, §7.4 | no |
| `app.mobileTabSwitcher` | workspace/ | everyone | PL §6.9 | no |
| `app.mobileQuickActions` | workspace/ | everyone | PL §6.9 | no |
| `app.embedRegistry` | markdown/ | everyone; plugins: Kanban | PL §6.7 | yes — Kanban |
| `app.foldManager` | editor/ | everyone; plugins: Calendar, Kanban | PL §6.9 | no |
| `app.mobileToolbar` | editor/ | everyone; plugins: Kanban | PS §2 | no |
| `app.plugins` | plugin/ | everyone; plugins: Kanban, Style Settings, Copilot | PL §6.1 | yes — Kanban, Style Settings, Copilot |
| `app.commands` | plugin/ | everyone; plugins: Style Settings | PL §6.2 | yes — `Plugin.addCommand`; Style Settings calls `removeCommand` |
| `app.hotkeyManager` | plugin/ | everyone | PL §6.6 | no |
| `app.internalPlugins` | plugin/ | everyone; plugins: Dataview, Templater, Calendar, Kanban, Copilot | PL §6.4 | no |
| `app.setting` | plugin/ | everyone | PL §6.3 | yes — `Plugin.addSettingTab` |
| `app.customCss` | plugin/ | everyone | PL §6.5 | yes — `Plugin.loadCSS` |
| `app.cli` | plugin/ | everyone; plugins: Templater | PL §6.9 | yes — Templater |
<!--/GEN:seam-tables-->

### Behaviour of public members that other owners depend on

These are not extra members but promises about public ones; they are seams all the same.

| Member | Owner | Consumers | Spec | On a plugin load path? |
|---|---|---|---|---|
| `adapter.read` / `readBinary` of a missing file rejects with an error whose `code === 'ENOENT'` | vault/ | plugin/ (`Plugin.loadData` maps exactly that to `null`) | PL §4.7 | yes — seven plugins call `loadData` in `onload` |
| `adapter.write(path, data, { mtime })` stores that `mtime`; `stat` and the change event report the same number | vault/ (and the server) | plugin/ (`Plugin.saveData`, external-change detection) | PL §4.7 | yes — `saveData` (Voice, Templater, Calendar, Kanban) |
| `adapter.list` returns dot entries; `vault.getFiles()` never does | vault/ | plugin/ (manifests, themes, snippets) | VF §2.1 | yes — plugin discovery |
| `adapter instanceof FileSystemAdapter` is `false` | vault/ | plugins: Templater, Copilot | PL §7.4 | no |
| `Events.on` returns `{ e, name, fn, ctx }`; `trigger` accepts any name and any arguments | base/ | everyone; plugins: all | PL §5.1, PS §4.6 | yes |
| `workspace.onLayoutReady(cb)` queues `{ pluginId: app.plugins.loadingPluginId, callback }` while `onLayoutReadyCallbacks` is an array, runs `cb` synchronously once it is `null` | workspace/ | plugin/; plugins: seven | PL §4.4 | yes |
| `workspace.updateOptions()` is a no-op until `layoutReady`, then calls `updateOptions()` on the view of every Markdown leaf | workspace/ | plugin/ (`registerEditorExtension`), editor/; plugins: Dataview, Templater | PL §5.3, ED §4.2 | yes |
| `workspace.activeEditor` getter/setter over `_activeEditor` | workspace/ | editor/ (focus handler), plugin/ (editor commands); plugins: Templater, Kanban | ED §3.3 | no |
| `workspace.getLeavesOfType`, `iterateAllLeaves`, `detachLeavesOfType`, `getActiveViewOfType`, `getActiveFile` work before the layout exists (empty result / `null`) | workspace/ | plugins: Voice, Calendar, Tasks, Kanban, Style Settings, Copilot | PL §4.1, PS §4.5 | yes |
| `commands.addCommand(cmd)` assigns `cmd.checkCallback` for editor commands and drops `mobileOnly` ones on a non-mobile host (never in HakDoc) | plugin/ | editor/ (the wrapper calls `getMode()` on the active editor) | PL §5.4, ED §3.3 | yes |
| `new MarkdownEditorConstructor(app, containerEl, owner)`: exactly three arguments, works with a plain-object owner and a proxied `app` | editor/ | plugins: Kanban | ED §3.6 | yes — Kanban |
| `MarkdownView#editor` is a prototype getter returning `editMode.editor` in every mode | editor/ | plugins: all that use editors | ED §3.1 | no |
| `Plugin.registerMarkdownPostProcessor` / `registerMarkdownCodeBlockProcessor` register through the `MarkdownPreviewRenderer` statics and then trigger workspace `post-processor-change` themselves, again from their cleanup; the statics trigger nothing | plugin/ | markdown/ (reading views listen) ; plugins: Dataview | PL §5.3 | yes — Dataview |
| `editor.containerEl` is `cm.dom` (`.cm-editor`); the edit component's `containerEl` is the element its constructor was given and its root is `editorEl` (`.markdown-source-view`) | editor/ | plugins and core plugins that walk up from an editor | ED §2, §3.2, §3.6 | no |
| `MarkdownRenderer.render` appends synchronously, calls every post-processor once before returning, resolves when promises and embeds settle | markdown/ | editor/ (embed preview, Live Preview widgets), ui/ | MD §5.4 | no |
| `Platform` profile: `isMobile`, `isMobileApp` true; `isDesktop`, `isDesktopApp` false | base/ | everyone; plugins: Templater, Copilot, Kanban | PL §7.4 | yes — Templater, Copilot |

## 2. Boot sequence

Phases are the eight steps of ARCH "Start-up sequence"; construction order follows PL §4.1.
`boot.ts` and `App` belong to plugin/. Everything `App` constructs comes in through
`AppParts.constructors`, so `App` typechecks and tests without the other owners' files.

### 2.1 Call list

```
Phase 1  boot.ts
  installGlobals()                                   base/; nothing else runs before it      [GD §2, §12.4]

Phase 2  boot.ts
  api    = getServerApi()
  events = new ServerEvents(api.eventsUrl()); events.start()      before the tree request, so no change is missed
  { vaultName, appId } from the server                            awaited (appId: see "Open requests")
  tree        = api.tree()                                        NOT awaited
  configFiles = api.readMany([<configDir>/app.json, appearance.json, core-plugins.json,
                              community-plugins.json, hotkeys.json, types.json, <layout file>])   NOT awaited

Phase 3  boot.ts
  app = new App({ api, events, appId, vaultName, tree, configFiles, containerEl: document.body }, appParts)
    App constructor, synchronous, in this order                                              [PL §4.1 step 1-2]
      embedRegistry = new EmbedRegistry()            markdown/
      viewRegistry  = new ViewRegistry()             workspace/
      api, events, appId, title, isMobile = Platform.isMobile
      scope  = new Scope()                           base/
      keymap = new Keymap(scope)                     base/
      commands      = new CommandManager(app)        plugin/
      hotkeyManager = new HotkeyManager(app)         plugin/   installs its catch-all handler on app.scope
      dragManager   = new DragManager(app)           workspace/
      dom           = { appContainerEl > [horizontalMainContainerEl > workspaceEl], statusBarEl }   created, not attached
      customCss     = new CustomCss(app)             plugin/   styleEl is in document.head from here on
      renderContext = new RenderContext()            bases/ (skeleton)
      secretStorage = new SecretStorage(app)         plugin/
      cli           = new AppCli(app)                plugin/
      vault         = new Vault(app, new HttpAdapter(api), vaultName)   vault/   subscribes to app.events
      body class obsidian-app; is-focused tracking. The platform classes (mod-<os>, is-mobile,
      is-phone|is-tablet, is-ios|is-android, styled-scrollbars) come from base/'s platform module. [GD §12.2, §12.4]
  window.app = app
  await app.boot()
    3.1  adapter.prime(await configFiles)
    3.2  await vault.loadConfig()                                                            [PL §4.1 step 2]
    3.3  construct, in this order                                                            [PL §4.1 step 3]
           editorSuggest       = new EditorSuggestManager(app)                   editor/   adds the four built-in suggests
           workspace           = new Workspace(app, { containerEl: dom.workspaceEl, editorSuggest })   workspace/
           fileManager         = new FileManager(app)                            vault/
           statusBar           = new StatusBar(app, dom.statusBarEl)             workspace/
           metadataCache       = new MetadataCache(app)                          metadata/
           metadataTypeManager = new MetadataTypeManager(app)                    metadata/
           foldManager         = new FoldManager(app)                            editor/
           internalPlugins     = new InternalPluginManager(app)                  plugin/
           plugins             = new PluginManager(app)                          plugin/
           setting             = new SettingModal(app)                           plugin/ (web/src/settings)
           mobileToolbar       = new MobileToolbar(app)                          editor/
           mobileNavbar        = new MobileNavbar(app)                           workspace/
           mobileTabSwitcher   = new MobileTabSwitcher(app)                      workspace/
           mobileQuickActions  = new MobileQuickActions(app)                     workspace/
    3.4  App applies appearance: accent, theme class, fonts, font size, tab size, then the config
         classes show-inline-title, is-floating-nav, auto-full-screen, show-ribbon, show-view-header   [GD §12.2, §12.4]
    3.5  customCss.load()                            NOT awaited; fires workspace css-change when done [PL §4.1 step 4]
    3.6  options.containerEl.appendChild(dom.appContainerEl)        "mount the app shell"; .app-container has no-transition
         keymap.listen(window)                                      key events reach the scope stack from here on  [PL §6.12]
    3.7  await metadataTypeManager.load()
         await secretStorage.load()
         await hotkeyManager.load()                                                          [PL §4.1 step 5]
    3.8  builtins, in this order: ui, workspace, markdown, editor, plugin   (parts.builtins[owner]?.(app))

Phase 4
    4.1  for (def of parts.corePlugins) internalPlugins.loadPlugin(def)     instance created, nothing enabled
    4.2  await internalPlugins.enable()                                                      [PL §4.1 step 6]

Phase 5
    5.1  await plugins.initialize()          loadManifests → enabled list → enablePlugin(id) one by one   [PL §4.1 step 7, §4.3]

Phase 6
    6.1  vault.populate(await tree)          create × N, synchronously                        [PL §4.1 step 8]

Phase 7
    7.1  await metadataCache.initialize()    first full pass done; `resolved` has fired      [ARCH decisions after the foundation stage, 3]
    7.2  await workspace.loadLayout()        splits, leaves, views; layoutReady still false   [PL §4.4]
                                             the layout file is workspace-mobile.json on every device (Decisions, 25)

Phase 8
    8.1  workspace.markLayoutReady()         layoutReady = true → layout-ready → queue = null → drain   [PL §4.4]
    8.2  App: opening behaviour (config openBehavior), an action carried by the page URL goes to
         workspace.protocolHandler.dispatch(params), no-transition removed 500 ms later       [VF §5.7, GD §12.3]
```

`app.boot()` resolves after 8.1; it does not wait for the callback drain
(`workspace.layoutReadyCallbacksDone`). The metadata index is complete by then (7.1).

Details the list leaves open, as implemented in `plugin/app.ts` and `boot.ts`:

- Before 3.1 `App` applies the per-device config folder override (localStorage `<appId>-config`,
  VF §1.1) with `vault.setConfigDir`; `boot.ts` prefetches from the same folder.
- 3.8 calls the optional `vault` and `metadata` registrars first, then `ui`, `workspace`, `markdown`,
  `editor`, `plugin`.
- `boot.ts` passes `AppOptions.onProgress(phase)`; `App` reports `config`, `core-plugins`, `plugins`,
  `vault`, `metadata`, `layout`, `ready` (type `BootPhase`) as each phase starts, for the splash.
- `boot.ts` assigns `window.Notice` (the exported class) right after the globals are installed.
- 8.2 also starts intercepting clicks on `obsidian://` links (the same `protocolHandler.dispatch`),
  and, five seconds later and at most every twelve hours, `plugins.checkForDeprecations()`.

### 2.2 Rules for constructors

- A constructor stores `app`, performs no request and fires no event.
- It may read only `app.*` members constructed **before** it in the list above; everything else is
  reached lazily, at call time. Each `XConstructor` type states its exceptions.
- Constructors of step 3.3 run after the config is loaded and may call `app.vault.getConfig`.
  Constructors of the first group must not: the config is not loaded yet.
- A constructor may build DOM inside the element it is handed. Nothing is in the document until
  step 3.6, except `customCss.styleEl` (in `head` from construction) and the body classes.
- Between `new App()` returning and step 3.3, `app.workspace`, `app.metadataCache`, `app.plugins`
  and the other step-3.3 members are `undefined`. No code outside `App` runs in that window.

### 2.3 Invariants

| Moment | What holds |
|---|---|
| Phase 3.8, each registrar | Every manager exists; config, property types, secrets and hotkeys are loaded; registries are empty except for earlier registrars; no plugin of any kind is loaded. |
| Phase 4, a core plugin's `onload` | As below for community plugins, except `app.plugins.manifests` and `app.plugins.plugins` are still `{}` and `enabledPlugins` is empty. Core plugins defer vault and layout work to `workspace.onLayoutReady` like everyone else. |
| Phase 5, a community plugin's module evaluation, constructor and whole `onload` | `window.app === app`. `app.plugins.plugins[id] === this` and `app.plugins.loadingPluginId === id` (PL §9 item 4). `vault.getFiles()` is `[]`, `vault.getRoot()` is an empty root, `vault.getAbstractFileByPath(x)` is `null`. `metadataCache.getFileCache(f)` is `null`, `resolvedLinks` is `{}`. `workspace.layoutReady === false`; `rootSplit`, `leftSplit`, `rightSplit`, `floatingSplit` and `activeLeaf` are `null` (not `undefined`); `onLayoutReadyCallbacks` is an array; `leftRibbon` exists and takes buttons; `getLeavesOfType()` returns `[]`. `workspace.editorSuggest.suggests` holds the four built-ins (five with `slash-command`). `app.customCss.styleEl` is in `head`; the plugin's own `<style>` is not (it is inserted right before `styleEl` after `onload` settles). Every enabled core plugin has finished `onload`. Every plugin earlier in `community-plugins.json` is fully loaded, stylesheet included. `vault.getConfig` answers from the loaded config. |
| Phase 6, vault `create` for pre-existing files | `layoutReady` false, splits `null`, file count growing; parents are created before children. |
| Phase 7.2, view constructors and `onOpen` of visible leaves | Vault complete; `metadataCache.getFileCache` answers for every note and `resolvedLinks` is complete; `layoutReady` still `false`; `active-leaf-change`, `file-open`, `layout-change` and `resize` are held back (other workspace events are not). Leaves that are not visible hold a deferred placeholder; unregistered view types hold an "unknown view" placeholder that keeps the state (PL §4.4). |
| Phase 8.1, `layout-ready` listeners and `onLayoutReady` callbacks | `layoutReady === true`; all files present; `rootSplit`, `leftSplit`, `rightSplit` set; `activeLeaf` non-null. `layout-ready` listeners run synchronously inside `markLayoutReady()`, before the first `active-leaf-change`. Callbacks run in registration order, one per macrotask; a callback registered from a `layout-ready` listener is queued with the rest, one registered from inside a draining callback runs synchronously. |
| During 7.1 | `metadataCache` `changed` per freshly parsed note, `resolve` per note, then the first `resolved`; `initialized` is `true` afterwards. All of it before the layout loads (see Decisions, 5). |
| After layout load, whenever `file-open` fires | `activeLeaf` is non-null (Calendar destructures it; PL §7.3). |

Observable event order on a cold start: plugin `onload`s → vault `create` × N → workspace
metadata-cache `changed` / `resolve` × N → `resolved` → workspace `layout-ready` → `active-leaf-change` →
`onLayoutReady` callbacks → `layout-change`.

Why this order (PL §4.4): `markLayoutReady()` arms the 0 ms active-leaf timer and the 10 ms
`layout-change` timer, triggers `layout-ready` synchronously, and only then starts the drain, whose
every callback is preceded by a zero-delay sleep. So `layout-ready` listeners run inside the call,
`active-leaf-change` (and `file-open`) fire before the first `onLayoutReady` callback, and
`layout-change` follows about 10 ms later, which is after the callbacks unless they are slow.
Exactly these four are held back while `layoutReady` is `false`: `loadLayout()` restores leaves and
the active leaf through `leaf.setViewState` and `workspace.setActiveLeaf` (section 5) without
`active-leaf-change`, `file-open`, `layout-change` or `resize` reaching a listener, because the two
debounced notifiers behind them do nothing before readiness. `workspace.trigger()` is never gated:
`css-change` (from `customCss.load()` and from Style Settings), `hover-link-sources-changed` (Kanban
registers a hover source in `onload`) and every plugin-defined name are delivered at any time.

### 2.4 Built-in registrars

Each owner exports one function `(app: AppInternal) => void` (type `BuiltinRegistrar`); `App` calls
them once in step 3.8. They are the only place where built-in view types, embed creators, commands
and protocol actions are registered, so no owner pre-registers something a plugin registers
(PL §6.7: a duplicate registration makes the plugin's `onload` throw).

| Order | Owner | Registers |
|---|---|---|
| 1 | ui/ | The delegated `[aria-label]` tooltip handler on `body` (GD §12.3). Also keeps `--keyboard-height` on `body` in step with the on-screen keyboard and declares `--safe-area-inset-*` there (DC §11.2), and sets `window.Notice` (GD §10). |
| 2 | workspace/ | View types `empty`, `image`, `audio`, `video`, `pdf` and their extensions (PL §6.7); `workspace:*` commands; protocol actions `open`, `new` (VF §5.7). |
| 3 | markdown/ | The twelve built-in post-processors in the order of MD §5.1 (done at module evaluation of `markdown/renderer`; the registrar only makes sure of it); embed creators for the image, audio, video and pdf extensions; one delegated link handler on `document.body`, the fallback for Markdown rendered outside a reading view (`a.internal-link`, `a.tag`, `obsidian://` and bare-fragment anchors; skipped when the event is already `defaultPrevented` or was stopped nearer the link). |
| 4 | editor/ | View type `markdown` + extension `md`; the `md` embed creator (ED §3.6); `editor:*` commands (ED §9). |
| 5 | plugin/ | `app:*` commands; built-in setting tabs; protocol actions `show-plugin`, `show-theme`. |

vault/ and metadata/ have nothing to register today; `AppParts.builtins` has optional slots for them.
The four built-in editor suggests are added by `EditorSuggestManager`'s constructor (PL §5.3), the
built-in property widgets by `MetadataTypeManager`'s.

### 2.5 Composition module

One module, written when the branches meet, builds `AppParts` from the real classes. Proposed
locations, so that it is mechanical (an owner who chooses another file name says so in the hand-off):

| `AppConstructors` key | Module (under `web/src/obsidian/` unless noted) | Export |
|---|---|---|
| `EmbedRegistry` | `markdown/embed-registry.ts` | `EmbedRegistry` |
| `ViewRegistry` | `workspace/view-registry.ts` | `ViewRegistry` |
| `Scope`, `Keymap` | `base/keymap.ts` (exists) | `Scope`, `Keymap` |
| `CommandManager` | `plugin/commands.ts` | `CommandManager` |
| `HotkeyManager` | `plugin/hotkeys.ts` | `HotkeyManager` |
| `DragManager` | `workspace/drag-manager.ts` | `DragManager` |
| `CustomCss` | `plugin/custom-css.ts` | `CustomCss` |
| `RenderContext` | `bases/bases.ts` (exists) | `RenderContext` |
| `SecretStorage` | `plugin/secret-storage.ts` (exists) | `SecretStorage` |
| `AppCli` | `plugin/cli.ts` | `AppCli` |
| `HttpAdapter` | `vault/http-adapter.ts` | `HttpAdapter` |
| `Vault` | `vault/vault.ts` (exists) | `Vault` |
| `EditorSuggestManager` | `editor/editor-suggest-manager.ts` | `EditorSuggestManager` |
| `Workspace` | `workspace/workspace.ts` (exists) | `Workspace` |
| `FileManager` | `vault/file-manager.ts` (exists) | `FileManager` |
| `StatusBar` | `workspace/status-bar.ts` | `StatusBar` |
| `MetadataCache` | `metadata/metadata-cache.ts` (exists) | `MetadataCache` |
| `MetadataTypeManager` | `metadata/metadata-type-manager.ts` | `MetadataTypeManager` |
| `FoldManager` | `editor/fold-manager.ts` | `FoldManager` |
| `InternalPluginManager` | `plugin/internal-plugins.ts` | `InternalPluginManager` |
| `PluginManager` | `plugin/plugin-manager.ts` | `PluginManager` |
| `SettingModal` | `web/src/settings/setting-modal.ts` | `SettingModal` |
| `MobileToolbar` | `editor/mobile-toolbar.ts` | `MobileToolbar` |
| `MobileNavbar`, `MobileTabSwitcher`, `MobileQuickActions` | `workspace/mobile.ts` | same names |
| registrars | `<owner>/builtins.ts` | `registerBuiltins` |
| `App` | `plugin/app.ts` (exists) | `App` |
| modules plugins may `require` | `plugin/module-registry.ts` | `registerPluginModules(map)` — called once by the composition with editor/'s map of `@codemirror/*` and `@lezer/*` instances; `obsidian` needs no registration |
| the composition itself | `web/src/compose.ts` | `appParts: AppParts` |

`corePlugins` comes from `import.meta.glob('./core/*/index.ts', { eager: true })` (ARCH "Internal
plugins"), sorted by id.

## 3. DOM mount points

Who creates which container and which classes it must carry at the boundary between owners. The
complete trees are in DC §2-§9; HakDoc always presents the mobile profile, so the workspace follows
DC §9 (drawers, tab row on tablets), with both the old and the new spelling of renamed classes
(DC §14).

| Element | Created by | Parent | Filled by / notes |
|---|---|---|---|
| `body` classes `theme-dark`\|`theme-light`, `obsidian-app`, `is-focused`, `show-inline-title`, `is-floating-nav`, `auto-full-screen`, `show-ribbon`, `show-view-header`; inline `--font-text-size`, `--indent-size`, accent properties | plugin/ (`App`) | — | GD §12.2. Unknown classes on `body` are never stripped (Style Settings, Minimal). |
| `body` classes `mod-macos`\|`mod-windows`\|`mod-linux`, `is-mobile`, `is-phone`\|`is-tablet`, `is-ios`\|`is-android`, `styled-scrollbars` | base/ (platform module; applied before `App` is constructed and kept live) | — | GD §12.1-12.2; phone/tablet switch `(min-width: 600px) and (min-height: 600px)`. |
| `body.mod-toolbar-open` | editor/ (`MobileToolbar`) | — | While the toolbar is shown (DC §9). |
| `body.is-grabbing` | workspace/ (`DragManager`) | — | During a drag; tooltips stay silent (GD §12.3). |
| `div.app-container` (`app.dom.appContainerEl`) | plugin/ (`App`) | `options.containerEl` (`body`), attached in step 3.6 | Carries `no-transition` from 3.2 until 500 ms after 8.1 (GD §12.3). |
| `div.horizontal-main-container` (`app.dom.horizontalMainContainerEl`) | plugin/ | `.app-container`, first child | — |
| `div.workspace` (`app.dom.workspaceEl` = `workspace.containerEl`) | plugin/ | `.horizontal-main-container` | workspace/ fills it: left drawer `div.workspace-drawer.mod-primary.mod-left`, root `div.workspace-split.mod-vertical.mod-root`, right drawer `div.workspace-drawer.mod-secondary.mod-right`; toggles `is-left-sidedock-open is-primary-sidedock-open` / `is-right-sidedock-open is-secondary-sidedock-open` on it (DC §3, §9). |
| Ribbon `div.side-dock-ribbon.mod-primary` with `div.side-dock-actions` and `div.side-dock-settings` (`leftRibbon.containerEl`, `ribbonItemsEl`, `ribbonSettingEl`) | workspace/ (`Workspace` constructor) | inside the left drawer (`.workspace-drawer-ribbon`, DC §9) | Exists, detached or not, before any plugin loads. Buttons: `div.clickable-icon.side-dock-ribbon-action[aria-label][data-tooltip-position="right"][data-tooltip-delay="300"]` (DC §3.1). |
| `div.status-bar` (`app.dom.statusBarEl` = `statusBar.containerEl`) | plugin/ | `.app-container`, after `.horizontal-main-container` | workspace/ (`StatusBar`) appends `div.status-bar-item`; plugin/ (`Plugin.addStatusBarItem`) adds `plugin-<id>`. In the DOM, not displayed on the mobile profile (PL §7.2). |
| `div.mobile-navbar.mod-raised` (`app.mobileNavbar.containerEl`) | workspace/ (`MobileNavbar`) | `.app-container`, after `.status-bar` | Phone: visible; tablet: `display: none` (DC §9). |
| `div.mobile-toolbar` | editor/ (`MobileToolbar`) | `.app-container`, last | Present while an editor has focus (DC §9). |
| `div.workspace-leaf` > `div.workspace-leaf-content[data-type]` (`view.containerEl`) | workspace/ (`WorkspaceLeaf`, `View`) | tab container / drawer | `ItemView` adds `div.view-header` then `div.view-content` (`contentEl`) as children 0 and 1; nothing may be inserted before them for plugin views (DC §3.4). A deferred leaf has an empty content element with `data-type="undefined"`. |
| `div.view-header` (`headerEl`) with `div.view-header-left` > `div.view-header-nav-buttons` (`backButtonEl`, `forwardButtonEl`), `div.view-header-title-container` (`titleContainerEl`) > `div.view-header-title-parent` (`titleParentEl`) + `div.view-header-title` (`titleEl`), `div.view-actions` (`actionsEl`, holding `moreOptionsButtonEl`); on our mobile profile also the first child of `.view-header-left`, `button.view-action.clickable-icon.mod-left-split-toggle.mod-raised.sidebar-toggle-button.mod-primary.mod-left` (`leftSidebarToggleEl`) | workspace/ (`ItemView`, see `ItemViewHeader`) | `view.containerEl`, child 0 | editor/ (`MarkdownView`) adds its reading/editing toggle (`modeButtonEl`) through `addAction`; subclasses never rebuild the header (DC §3.4, §9, ED §3.1). |
| `[data-mode="source"\|"preview"]` on `.workspace-leaf-content[data-type="markdown"]` | editor/ (`MarkdownView`) | — | ED §3.1. |
| `div.markdown-source-view.cm-s-obsidian.mod-cm6` (`editMode.editorEl`) | editor/ | `view.contentEl` | Always present next to the reading view; the hidden mode has inline `display: none` (DC §5). |
| `div.markdown-reading-view` > `div.markdown-preview-view.markdown-rendered` (`previewMode.containerEl`) | markdown/ (`MarkdownPreviewView`) | `owner.contentEl`, handed over in the constructor | markdown/ also creates the empty `div.mod-header.mod-ui` (`headerEl`) and `div.mod-footer.mod-ui` (`footerEl`); editor/ puts `.inline-title` and `.metadata-container` into the header (DC §5). |
| `div.inline-title`, `div.metadata-container` | editor/ (`MarkdownView`) | `.cm-sizer` in the editor; `previewMode.headerEl` in the reading view | The property widgets come from `app.metadataTypeManager.registeredTypeWidgets[…].render` (metadata/). |
| `div.markdown-embed` > 2 × `div.markdown-embed-content` (`previewEl`, `editorEl`) | editor/ (the `md` embed) | `ctx.containerEl` given by the caller | The preview side is filled through `MarkdownRenderer.render` (DC §7.8, ED §3.6). |
| `span.internal-embed` and other embed hosts in rendered Markdown | markdown/ | rendered section | markdown/ calls `app.embedRegistry.getEmbedCreator(file)` and loads the component. |
| `div.block-language-<lang>` | markdown/ (`createCodeBlockPostProcessor`) | replaces the `pre` | In Live Preview editor/ wraps it in `div.cm-preview-code-block.cm-embed-block.markdown-rendered.cm-lang-<lang>` (MD §5.3). |
| `div.modal-container`, `div.menu`, `div.suggestion-bg`, `div.suggestion-container`, `div.popover.hover-popover`, `div.tooltip`, `div.notice-container` | ui/ | `body`, removed when closed | DC §2.1, §7. No other owner creates elements with these root classes. `app.setting.modalEl` is `div.modal.mod-settings.mod-sidebar-layout` inside a ui/ modal container. |
| `div.mobile-tab-switcher` | workspace/ (`MobileTabSwitcher`) | `body`, while open (phone) | DC §9. |
| `head`: base stylesheet → one `<style type="text/css">` per enabled plugin → theme `<style>` (`customCss.styleEl`) → one `<style>` per enabled snippet | plugin/ (`Plugin.loadCSS`, `CustomCss`) | `head` | Original text, comments included; plugin styles are inserted immediately before `styleEl`; snippets in alphabetical name order (PL §4.5, DC §2.2, VF §1.10). CodeMirror's own `<style>` comes first (editor/). |

## 4. Events

Every host `Events` object must carry **arbitrary names with arbitrary arguments**: plugins subscribe
to and trigger names of their own on the workspace, the vault and the metadata cache
(`dataview:refresh-views`, `dataview:index-ready`, `dataview:api-ready`, `dataview:metadata-change`,
`templater:all-templates-executed`, `templater:new-note-from-template`, `templater:template-appended`,
`templater:overwrite-file`, `periodic-notes:settings-updated`, `parse-style-settings`,
`settings-search-loaded`, `link-hover`; PS §4.6, §5). The host neither fires nor handles those. The
`on` type of each object (`EventsOn<Map>`) therefore ends in a catch-all overload.

`parse-style-settings` deserves a note: Style Settings listens to it and to `css-change`, and
re-reads `document.styleSheets`. It is triggered by other plugins and themes' helper code, never by
the host; the host's own signal is `css-change`.

### 4.1 Workspace (`WorkspaceEventMap`)

| Event | Arguments | Fired by | Public? |
|---|---|---|---|
| `quick-preview` | `(file: TFile, data: string)` | editor/ | yes |
| `resize` | `()` | workspace/ | yes |
| `active-leaf-change` | `(leaf: WorkspaceLeaf \| null)` | workspace/ (`_activeEditor` reset just before) | yes |
| `file-open` | `(file: TFile \| null)` | workspace/ | yes |
| `layout-change` | `()` | workspace/, debounced 10 ms | yes |
| `window-open`, `window-close` | `(win: WorkspaceWindow, window: Window)` | never | yes |
| `css-change` | `(info?: { source?: string })` | plugin/ (`CustomCss` after theme/snippet load or change; `App` after a theme-class or font change), always without argument. Style Settings triggers it with `{ source: 'style-settings' }`. | yes (the argument is not) |
| `file-menu` | `(menu: Menu, file: TAbstractFile, source: string, leaf?: WorkspaceLeaf \| null)` | workspace/, core plugins; Calendar and Copilot trigger it themselves | yes |
| `files-menu` | `(menu: Menu, files: TAbstractFile[], source: string, leaf?: WorkspaceLeaf \| null)` | core plugins | yes |
| `url-menu` | `(menu: Menu, url: string)` | workspace/ | yes |
| `editor-menu` | `(menu: Menu, editor: Editor, info: MarkdownView \| MarkdownFileInfo)` | editor/, after the host items and before `onMenu` | yes |
| `editor-change` | `(editor: Editor, info: MarkdownView \| MarkdownFileInfo)` | editor/, for every view update with `docChanged`; not when the state is recreated | yes |
| `editor-paste` | `(evt: ClipboardEvent, editor: Editor, info: MarkdownView \| MarkdownFileInfo)` | editor/, unless already default-prevented | yes |
| `editor-drop` | `(evt: DragEvent, editor: Editor, info: MarkdownView \| MarkdownFileInfo)` | editor/, external data only | yes |
| `property-menu` | `(menu: Menu, properties: string[], source: string)` | editor/ (properties editor) | yes |
| `quit` | `(tasks: Tasks)` | never | yes |
| `layout-ready` | `()` | workspace/ (`markLayoutReady`), once | **no** — Calendar listens |
| `hover-link` | `(info: { event, source, hoverParent, targetEl, linktext, sourcePath?, state? })` | markdown/, editor/, core plugins, and plugins (Kanban); handled by the `page-preview` core plugin | **no** |
| `hover-link-sources-changed` | `()` | workspace/ (`registerHoverLinkSource` / `unregister…`) | **no** |
| `post-processor-change` | `()` | plugin/ (`Plugin.registerMarkdownPostProcessor` / `registerMarkdownCodeBlockProcessor`: once after registering, once from the cleanup); never the static registry. markdown/'s reading views listen and re-render | **no** |
| `editor-selection-change` | `(editor: Editor, info: MarkdownView \| MarkdownFileInfo)` | editor/ | **no** |
| `markdown-scroll` | `(view: MarkdownView \| MarkdownFileInfo)` | editor/ (`MarkdownView.onMarkdownScroll`, embeds) | **no** |
| `leaf-menu`, `tab-group-menu`, `markdown-viewport-menu`, `receive-text-menu`, `receive-files-menu`, `search:results-menu`, `window-frame-change`, `swipe` | not observed | whoever implements the feature | **no** (name only, PL §6.11) |

### 4.2 Vault (`VaultEventMap`)

| Event | Arguments | Fired by | Public? |
|---|---|---|---|
| `create` | `(file: TAbstractFile)` | vault/; also once per existing folder and file in `populate` | yes |
| `modify` | `(file: TAbstractFile)` | vault/ | yes |
| `delete` | `(file: TAbstractFile)` | vault/; metadata-cache `deleted` comes first | yes |
| `rename` | `(file: TAbstractFile, oldPath: string)` | vault/; a remote delete+create pair with equal size and mtime is reported as this | yes |
| `config-changed` | `(key: string)` | vault/ (`setConfig`, external change to app.json / appearance.json) | **no** |
| `raw` | `(path: string)` | vault/, for every server change event, dot paths and own writes included | **no** |
| `hakdoc:sync` | `(state: { online: boolean, pending: number, failed: number })` | vault/, whenever the connection state or the offline write queue changes | **no** (HakDoc's own) |
| `hakdoc:conflict` | `(info: { path: string, conflictPath: string })` | vault/, when an edit queued offline met a newer server version and was saved as a conflict copy | **no** (HakDoc's own) |
| `hakdoc:write-failed` | `(info: { path: string, code: string, message: string })` | vault/, when the server refuses a queued write for good | **no** (HakDoc's own) |
| `closed`, `unreadable`, `external-watch` | not observed | — | **no** (name only, PL §6.10) |

#### Vault write and sync contract

What the events above and `app.vault.adapter` promise to the other owners. It lives here, next to
the vault's events, rather than among the numbered decisions.

- **Writes carry the version they are based on.** `vault.modify`, `modifyBinary`, `process`, `create`
  and the settings save send `ifMtime` (server-api.md); nothing replaces a version this client has
  not seen. `modify` takes the base from its `ifMtime` option (`VaultWriteOptions`) and otherwise
  from `file.stat.mtime` at the moment the write runs, so a caller that holds text across a remote
  `modify` event (an editor with unsaved changes) passes the `stat.mtime` it loaded the text at and
  takes `file.stat.mtime` as its new base after each save. A refusal is settled silently only when
  nothing can be lost (the server already holds that content, or still holds the base content with
  another time); otherwise the call rejects with a `VaultConflict` (`code === 'ECONFLICT'`, also an
  `ApiError`) after `file.stat` was moved to the server's version and `modify` fired. "Keep mine"
  is writing again, "take theirs" is reading. `process` re-runs its callback on the newer text
  instead. `adapter.write` without `ifMtime` stays unconditional, as plugins expect of it.
- **Offline writes are queued, never merged blindly.** A write the server cannot receive — no
  connection, no answer within the deadline (15 s plus time for the size), or a 5xx — resolves
  normally: it is stored per path in memory and IndexedDB (`<appId>-hakdoc-writes`, shared by the
  tabs of the origin), the tree and every read show it, and it is sent when the server answers
  again, against the version it was first based on. If that version is gone the queued content is
  written next to the file as `<name> (conflict <date> <time>).<ext>`, the file keeps the server's
  version, and the vault fires `hakdoc:conflict`; a file deleted on the server in the meantime is
  written back. Queued writes without a base (`adapter.write` of plugin data) replace what is there
  when they are sent. Folder operations, renames and deletions are not queued: offline they reject
  with `code: 'EOFFLINE'`. `vault.isOnline`, `pendingWrites`, `failedWrites`, `recentConflicts`,
  `adapter.queuedWrites()` and the `hakdoc:sync` event expose the state.
- **The event `origin` is not used.** The server attributes changes by path and a ten-second
  window, so foreign changes carry this client's id too. The vault instead applies every reported
  state idempotently (same size and modification time: nothing to do), holds reports about a path
  while its own operation on that path is in flight, and recognises late echoes of its own
  superseded writes by their stat. A deletion and a creation with equal size and modification time
  that arrive within 500 ms, in either order, become one `rename` of the same `TFile`; a remote
  folder rename is reported as a `rename` per file plus `create` / `delete` for the folders.

### 4.3 Metadata cache (`MetadataCacheEventMap`)

| Event | Arguments | Fired by | Public? |
|---|---|---|---|
| `changed` | `(file: TFile, data: string, cache: CachedMetadata)` | metadata/, Markdown files only | yes |
| `deleted` | `(file: TFile, prevCache: CachedMetadata \| null)` | metadata/ | yes |
| `resolve` | `(file: TFile)` | metadata/ | yes |
| `resolved` | `()` | metadata/, whenever the resolution queue drains | yes |
| `finished` | `()` | metadata/, end of initialisation | **no** (name only, MD §6.5) |
| `index-progress` | `(progress: IndexProgress)` | metadata/, during the first pass: at most about ten per second, plus one per phase change | **no** (ours; the splash listens) |

### 4.4 Other `Events` objects

| Object | Events |
|---|---|
| `app.plugins` | `changed` `()` |
| `app.commands` | `changed` `()` |
| `app.internalPlugins` | `change` (argument not observed) |
| `app.viewRegistry` | `view-registered` `(type)`, `view-unregistered` `(type)`, `extensions-updated` `()` — the workspace listens and rebuilds non-deferred leaves of that type |
| `app.metadataTypeManager` | `changed` (argument not observed) |
| `app.workspace.protocolHandler` | an `Events` object; no event name observed |
| `WorkspaceLeaf` | public `pinned-change` `(pinned)`, `group-change` `(group)` |

## 5. Host methods plugins patch in place

Kanban wraps four host methods when the layout is ready and expects the original to exist and to be
called with the host object as `this` (PS §3.6):

| Method | Patched on | What the host must guarantee |
|---|---|---|
| `app.commands.executeCommand(command)` | the instance | `executeCommandById`, hotkey dispatch (`hotkeyManager.onTrigger`), the command palette, the mobile toolbar and every other trigger call `app.commands.executeCommand(…)` at call time. |
| `app.workspace.setActiveLeaf(leaf, …)` | the instance | Every focus change — click, `revealLeaf`, `openLinkText`, `leaf.openFile` with `active`, layout restore — goes through `workspace.setActiveLeaf`. |
| `WorkspaceLeaf.prototype.detach()` | the prototype | Closing a tab, `detachLeavesOfType`, layout replacement all call `leaf.detach()`. |
| `WorkspaceLeaf.prototype.setViewState(viewState, eState?)` | the prototype | Every path that puts a view into a leaf — `openFile`, `openLinkText`, layout restore, `loadIfDeferred`, `rebuildView`, view-registry rebuilds — calls `leaf.setViewState(…)`. Kanban swaps `markdown` for `kanban` there. |

Rules that follow, for these four and for anything else plugins may wrap later:

- They are ordinary prototype methods: no arrow-function class properties, no methods defined per
  instance in the constructor.
- Call them through the object every time (`this.setViewState(…)`, `app.commands.executeCommand(…)`).
  Never keep a bound or captured reference (`const run = this.executeCommand.bind(this)`), and never
  call a private twin that bypasses the public method.

Related, not a patch but the same kind of constraint:

- Kanban hands the edit component a `Proxy` of `app` whose `vault.config` differs (ED §3.6).
  `vault.getConfig(key)` must therefore read `this.config[key]`, and `App` and `Vault` must not keep
  state that `getConfig` needs in `#private` fields (a private-field access through a proxy throws).
- Kanban subclasses the markdown-level edit component and overrides `buildLocalExtensions()`; the
  base class must call `this.buildLocalExtensions()`, `this.getDynamicExtensions()` and
  `this.onUpdate(…)` virtually.
- Plugins read and replace entries of `app.plugins.plugins`, `app.commands.commands` and
  `workspace.editorSuggest.suggests` directly; these are plain objects and arrays, not wrapped.

## 6. Decisions

Choices made where the specs leave room or disagree. Each is reflected in the types.

1. **Split nullability.** The typings declare `rootSplit`, `leftSplit`, `rightSplit` non-null, and
   `AppInternal` must stay assignable to `App`. `WorkspaceInternal` keeps the official types;
   `WorkspaceAnyPhase` (via `anyPhase(workspace)`) is the same object with `… | null`, and
   `WorkspaceBeforeLayout` is the exact pre-layout state. The class assigns `null` in its
   constructor with a cast. `floatingSplit` is untyped, so it is `… | null` everywhere.
2. **Construction by injection.** `new App(options, parts)` receives every class it constructs
   (`AppParts.constructors`). The alternative, direct imports of files that do not exist yet in the
   other worktrees, cannot typecheck in isolation. The composition module (2.5) is written at merge.
3. **Two construction groups, as observed.** The first group is built in the constructor, the
   second after `vault.loadConfig()` (PL §4.1 steps 1-3). The cost is a short window in which
   `app.workspace` and friends are `undefined`; the gain is that those constructors may read config
   and that no `mount`/`onConfigLoaded` hooks are needed.
4. **Boot method names.** Observed names are kept where the meaning matches: `plugins.initialize()`,
   `internalPlugins.loadPlugin(def)` / `enable()`, `metadataCache.initialize()`,
   `workspace.loadLayout()`, `hotkeyManager.load()`, `metadataTypeManager.load()`. Ours, because the
   observed call has a different shape or does not exist: `adapter.prime(files)`,
   `vault.loadConfig()`, `vault.populate(entries)` (observed: `vault.load()` scans the disk itself),
   `workspace.markLayoutReady()`, `secretStorage.load()`.
5. **`metadataCache.initialize()` waits for the first full pass** (replaced by ARCH "Decisions after
   the foundation stage", item 3; the earlier text said it resolved as soon as cached entries were
   readable). It resolves once every note has an entry (adopted from the persisted cache or freshly
   parsed), links are resolved, the first `resolved` has fired and `initialized` is `true`: the
   observed order of PL §4.1, `resolved` before the layout loads. A warm start reads the persisted
   cache and is fast; a cold start fetches and parses in batches off the main thread and reports
   `metadataCache.indexProgress` (`{ phase, done, total, cached }`) through the event
   `index-progress`, for the splash. It never rejects: a note that could not be read is retried in
   the background and gets its `changed` / `resolve` / `resolved` then.
6. **`loadLayout` and `markLayoutReady` are two calls.** The observed app does both inside
   `loadLayout`. Splitting them matches ARCH phases 7 and 8 and lets `App` (and tests) act between
   them.
7. **One registrar per owner** (2.4) instead of built-ins registered from constructors, so that the
   registries start empty and the order is explicit.
8. **The `md` embed creator belongs to editor/**, not markdown/. Kanban needs the returned object's
   `editMode` to sit on the edit-component class chain, which is editor/'s; the preview side needs
   only the public `MarkdownRenderer.render`. markdown/ owns the registry and the media creators and
   reaches the `md` creator at run time through `app.embedRegistry.getEmbedCreator(file)`.
9. **`new MarkdownPreviewView(owner)`.** The typings give it only the inherited `(containerEl)`
   constructor, which no plugin calls. Ours takes a `MarkdownPreviewOwner` (`app`, `file`,
   `contentEl`, optional callbacks), like the typed `MarkdownEditView(view)`. editor/ imports the
   existing skeleton class and casts it to `MarkdownPreviewViewConstructor` until the branches meet.
10. **`MarkdownViewMode`.** Both modes of a `MarkdownView` implement one interface (`show`, `hide`,
    `getFoldInfo`, `getEphemeralState`, `updateOptions`, …). The edit component has all of it on the
    observed prototype; for the reading view only part is stated in the specs and the rest is
    required by symmetry. `headerEl` / `footerEl` on the reading view and `onPreviewDataChange` on
    its owner are ours.
11. **Core plugins are `Plugin` subclasses** (ARCH principle 3). `wrapper.instance` is that instance
    with the observed fields (`id`, `name`, `description`, `defaultOn`, `plugin`, `options`)
    assigned onto it by the manager; it exists from registration. `options` is `{}` from
    `loadPlugin(def)` on and is replaced with the parsed data file by the manager right before
    `onload` when the plugin is enabled, so plugins that read
    `internalPlugins.plugins["daily-notes"].instance.options` always find an object. The wrapper's own `register…` methods exist with
    the observed names and arities for shape parity and are not what core plugins call.
12. **Mobile objects are never `null`** (`mobileToolbar`, `mobileNavbar`, `mobileTabSwitcher`,
    `mobileQuickActions`), because the profile is always mobile (PL §7.4). The toolbar belongs to
    editor/, the other three to workspace/.
13. **`raw` fires for own writes too**, as in the observed app; consumers apply the
    "newer than my last own write" modification-time rule (PL §4.7, VF §1.1).
14. **Restricted mode stays per device** in localStorage `enable-plugin-<appId>` (ARCH decisions),
    behind `plugins.isEnabled()` / `setEnable()`.
15. **Events typing.** `EventsOn<Map>` types the known names and ends in a catch-all. `trigger` keeps
    the official `(name: string, ...data: unknown[])` signature; `EventArgs<Map, 'name'>` is there for
    host code that wants its own trigger calls checked.
16. **Shapes taken from plugin call sites, not from the specs.** `Menu#addSections(string[])`
    (Kanban), `dragManager.dragLink(evt, linktext)` and `.onDragStart(evt, draggable)` (Copilot),
    `leaf.rebuildView()` (Dataview), `Scope#keys` being read in a suggest constructor (Kanban), the
    `hover-link` argument object (Kanban), `getBacklinksForFile(file).data` as a `Map` (Copilot).
    They were read in the public bundles to see the call form; the specs name most of them only.
17. **Name-only members** are typed with `unknown` parameters of the observed count and say so.
    `EditorInternalOnDemand` collects the editor-prototype members ED §2.7 allows to be added later.
18. **`adapter.basePath` and `adapter.fs.uri`** only have to be strings (Templater joins them for
    display). Suggested: the page origin for `fs.uri` and the vault name for `basePath`.
19. **`workspace.protocolHandlers`** (the pre-1.15 alias) is optional (PL §8).
20. **base/ contracts** (`EventRefInternal`, `EventsInternal`, `ComponentState`, `ScopeInternal`,
    `KeymapInternal`, `new Keymap(rootScope)` + `keymap.listen(win)`) are written down here because
    every owner relies on them, although base/ is implemented in a separate branch. They were
    compared with that branch's `Events`, `Component`, `Scope` and `Keymap` as they stood when this
    was written and match; `keymap.windowScopes` is optional because that implementation has none.
    The same holds for `Component#registerScopeEvent` and the `Keymap` statics (`KeymapStatics`):
    the observed names are all listed, and `Keymap.init` / `Keymap.global`, of which the specs give
    nothing but the name, are optional.
21. **`post-processor-change` is plugin/'s to fire.** PL §5.3 lists the event under what
    `Plugin.registerMarkdownPostProcessor` and `registerMarkdownCodeBlockProcessor` do, and the
    registry statics (`MarkdownPreviewRenderer.registerPostProcessor`, …) are typed without an
    `app`. So the `Plugin` methods trigger it (after registering, and again from the cleanup) and
    the statics never do; exactly one event per plugin call.
22. **`ItemViewHeader`.** ED §3.1 lists `headerEl`, `titleEl`, `titleContainerEl`, `titleParentEl`,
    `actionsEl`, `backButtonEl`, `forwardButtonEl`, `moreOptionsButtonEl` and `leftSidebarToggleEl`
    as own properties of a `MarkdownView`. That workspace/'s `ItemView` builds them, and which
    element of the header tree (DC §3.4, §9) each one is, is our reading: the names are observed,
    the mapping is inferred. The remaining name-only properties of that list (`dirty`,
    `lastSavedData`, `savePromise`, `isPlaintext`, `fileBeingRenamed`, `initialScope`,
    `canDropAnywhere`, `modeButtonEl`) stay on `MarkdownViewInternal`; no owner may rely on them
    across folders.
23. **Four layout events wait for `markLayoutReady`.** `loadLayout()` goes through `setViewState`
    and `setActiveLeaf`, but `active-leaf-change`, `file-open`, `layout-change` and `resize` are
    held back while `layoutReady` is `false` (their debounced notifiers check the flag);
    `markLayoutReady()` then produces the order of PL §4.4 (`layout-ready` → `active-leaf-change`
    → callbacks → `layout-change`). Nothing else is held back: `trigger()` is not gated.
24. **`instance.options` of a core plugin is always an object.** PL §6.4 observed `options` on
    configurable core plugins only. Here the manager assigns `{}` to every instance at
    `loadPlugin(def)` and replaces it with the parsed data file before `onload`; a superset of the
    observation, chosen so that one owner (the manager) writes the field.

25. **One layout file: `workspace-mobile.json`.** The host presents the mobile profile on every
    device (ARCH principle 7), so the workspace reads and writes the mobile layout file on wide and
    narrow screens alike, with `mobile-drawer` nodes for both sidebars. `workspace.json` belongs to
    the desktop app: it is imported once when no mobile file exists (sidebar tab groups flattened
    into a drawer, the sidebar width kept as the docked width) and never written. This replaces
    "`workspace.json` (`workspace-mobile.json` on phones)" in ARCH start-up step 7. One key is ours:
    a docked drawer that the user closed is written with `collapsed: true`, which the reference
    shape does not have and ignores.
26. **What the workspace sets inline, and the one element it adds.** Function, not looks, is set as
    inline style by workspace/: `display: none` on tabs that are not on show, on a closed drawer and,
    on the phone profile, on every tab group and split that is not on screen; `flex-grow` on split
    children (their share in percent); `width` on a docked drawer with a stored size; `transform` on
    a drawer while a finger drags it. Everything else is the stylesheet's. The scrim behind a drawer
    that lies over the content is an element of ours, the last child of `div.workspace`, with the
    class `workspace-drawer-backdrop` (DC §9 has no element for it).
27. **What `require` hands out is plugin/'s.** `plugin/module-registry.ts` builds the `obsidian`
    module object itself (a plain copy of `index.ts`, made on first use) and takes every other
    module from `registerPluginModules(map)`. It adds what the reference patches onto its own
    CodeMirror copy when the registered modules lack it (PL §3.3): the `PluginField` stub on
    `@codemirror/view` (in place on a plain object, on a plain copy of a module namespace) and the
    `Prec.override` / `extend` / `fallback` aliases. The `Tree.prototype.iterate` shim stays with
    editor/.
28. **Installation runs in the page.** ARCH decision 7 replaces the "server-side installer" of
    PL §2.5 and VF §5.6: `plugins.installPlugin`, `plugins.checkForUpdates` and
    `customCss.installTheme` download through `requestUrl` (the server's request proxy) from the
    two public origins and write through the adapter. The origins can be redirected for tests
    (`setRegistryEndpoints`, or localStorage `hakdoc-registry-endpoints`). Nothing else is
    contacted; the theme download counter of VF §5.1 is never posted.
29. **Members of plugin/'s classes beyond the seam types**, used by the settings screens only:
    `plugins.loadErrors` (id → why an enabled plugin is not running), `plugins.deprecations`,
    `internalPlugins.setPluginEnabled(id, enabled)`, `secretStorage.deleteSecret(id)`,
    `customCss.loaded` (promise of the first load).
30. **HakDoc's own core plugins carry a `hakdoc-` id.** The agent is a core plugin the reference app
    does not have. `InternalPluginDefinition.id` is therefore `CorePluginId | HakdocCorePluginId`;
    the two reference unions (30 ids, 21 on by default) stay exactly as observed. An own id always
    starts with `hakdoc-` (no reference id and no registry plugin id can collide with it), is on by
    default, and is stored like any other: one more key in `core-plugins.json` and its options in
    `<configDir>/<id>.json`. What another app does with a key it does not know was not observed;
    HakDoc's side of the bargain is that a key that went missing falls back to on (the manager's
    `defaultOn` rule), and that keys HakDoc does not know are carried over untouched. First such
    id: `hakdoc-agent`.

## 7. Open requests

Things outside these files that the contracts assume.

- **Server / `ServerApi`.** A stable per-vault `appId` (ARCH: minted once, kept in the server's data
  dir) must be exposed, for example in `GET /api/health`, together with the vault name that
  `vault.getName()` returns. `secretStorage.load()` needs secret endpoints. The plugin manager needs
  the wrapped-script endpoint of PL §3.2 and the installer calls of PL §2.5 / VF §5.
- **base/.** `Keymap`'s constructor takes the root scope and `listen(win)` starts it; `Events.on`
  returns `{ e, name, fn, ctx }`; `Component` keeps `_loaded`, `_events`, `_children`; `Scope`
  exposes `keys` and `parent`. If the base branch changes any of these, either side adapts at merge.
- **`export-parity.test.ts`.** The observed module exports `ViewRegistry`, `MarkdownPreviewSection`,
  `fuzzySearch` and `prepareQuery`, which the typings lack (PL Appendix A, §9 item 17); exporting
  them needs entries in `ALLOWED_EXTRA_EXPORTS`.
- **`web/src/compose.ts`** (2.5) is written when the branches meet.
