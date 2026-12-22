// Type-level test for the seam files: this file has no runtime code and is never imported. It is
// compiled by `npm run typecheck` (tsconfig includes src/**/*.ts) and fails to compile when
//   - a host-side interface stops being assignable to the official type it stands for,
//   - two owners' contracts stop fitting each other, or
//   - a member that the compat specs list as used by an acceptance plugin goes missing.
// It asserts nothing about the implementation classes; each owner adds `implements` there.
import type * as O from 'obsidian';
import type {
  AppBoot,
  AppConstructor,
  AppConstructors,
  AppInternal,
  AppParts,
  BuiltinRegistrar,
  CommandInternal,
  ComponentInternal,
  CorePluginDefaultOnId,
  CorePluginId,
  CorePluginInstanceMembers,
  CustomCss,
  EditorBuiltins,
  EditorInternal,
  EditorSuggestInternal,
  EditorSuggestManager,
  EmbedComponent,
  EmbedCreator,
  EventRefInternal,
  EventsInternal,
  FileManagerInternal,
  HotkeyManagerBoot,
  HttpAdapter,
  HttpAdapterBoot,
  InternalPluginDefinition,
  InternalPluginInstance,
  InternalPluginManagerBoot,
  InternalPluginWrapper,
  KeymapBoot,
  KeymapEventHandlerInternal,
  KeymapInternal,
  MarkdownBuiltins,
  MarkdownEditorComponent,
  MarkdownEditorConstructor,
  MarkdownEditorOwner,
  MarkdownEmbed,
  MarkdownPostProcessorContextInternal,
  MarkdownPostProcessorRegistry,
  MarkdownPreviewOwner,
  MarkdownPreviewViewConstructor,
  MarkdownPreviewViewInternal,
  MarkdownViewInternal,
  MarkdownViewMode,
  MenuInternal,
  MetadataCacheBoot,
  MetadataCacheInternal,
  MetadataTypeManagerBoot,
  ModalInternal,
  OwnerFolder,
  PluginBuiltins,
  PluginInternal,
  PluginManagerBoot,
  PluginManifestInternal,
  PluginSettingTabInternal,
  PopoverSuggestInternal,
  ScopeInternal,
  SecretStorageBoot,
  SettingModal,
  SettingTabInternal,
  UiBuiltins,
  VaultBoot,
  VaultInternal,
  WorkspaceAnyPhase,
  WorkspaceBeforeLayout,
  WorkspaceBoot,
  WorkspaceBuiltins,
  WorkspaceInternal,
  WorkspaceLeafInternal,
  WorkspaceParts,
  WorkspaceRibbonInternal,
  asInternal,
} from './internal';

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

type Assert<T extends true> = T;
/** `A` is assignable to `B`. */
type Extends<A, B> = [A] extends [B] ? true : false;
type Not<T extends boolean> = T extends true ? false : true;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;
type LastOf<U> = UnionToIntersection<U extends unknown ? () => U : never> extends () => infer L ? L : never;
/** Number of members of a union of literals. */
type UnionSize<U, Acc extends unknown[] = []> = [U] extends [never]
  ? Acc['length']
  : UnionSize<Exclude<U, LastOf<U>>, [...Acc, unknown]>;

/** `true` when the dotted path names a member, looking through `null`/`undefined` on the way. */
type HasPath<T, P extends string> = P extends `${infer Head}.${infer Rest}`
  ? Head extends keyof T
    ? HasPath<NonNullable<T[Head]>, Rest>
    : false
  : P extends keyof T
    ? true
    : false;
/** The paths of `P` that `T` lacks; `never` when all exist. */
type MissingPaths<T, P extends string> = { [K in P]: HasPath<T, K> extends true ? never : K }[P];

// ---------------------------------------------------------------------------------------------
// 1. Host interfaces are assignable to the official types
// ---------------------------------------------------------------------------------------------

export type OfficialAssignability = [
  Assert<Extends<AppInternal, O.App>>,
  Assert<Extends<VaultInternal, O.Vault>>,
  Assert<Extends<HttpAdapter, O.DataAdapter>>,
  Assert<Extends<FileManagerInternal, O.FileManager>>,
  Assert<Extends<MetadataCacheInternal, O.MetadataCache>>,
  Assert<Extends<WorkspaceInternal, O.Workspace>>,
  Assert<Extends<WorkspaceRibbonInternal, O.WorkspaceRibbon>>,
  Assert<Extends<WorkspaceLeafInternal, O.WorkspaceLeaf>>,
  Assert<Extends<KeymapInternal, O.Keymap>>,
  Assert<Extends<ScopeInternal, O.Scope>>,
  Assert<Extends<KeymapEventHandlerInternal, O.KeymapEventHandler>>,
  Assert<Extends<EventsInternal, O.Events>>,
  Assert<Extends<EventRefInternal, O.EventRef>>,
  Assert<Extends<ComponentInternal, O.Component>>,
  Assert<Extends<PluginInternal, O.Plugin>>,
  Assert<Extends<PluginManifestInternal, O.PluginManifest>>,
  Assert<Extends<CommandInternal, O.Command>>,
  Assert<Extends<SettingTabInternal, O.SettingTab>>,
  Assert<Extends<PluginSettingTabInternal, O.SettingTab>>,
  Assert<Extends<SettingModal, O.Modal>>,
  Assert<Extends<ModalInternal, O.Modal>>,
  Assert<Extends<MenuInternal, O.Menu>>,
  Assert<Extends<PopoverSuggestInternal<string>, O.PopoverSuggest<string>>>,
  Assert<Extends<EditorSuggestInternal<string>, O.EditorSuggest<string>>>,
  Assert<Extends<EditorInternal, O.Editor>>,
  Assert<Extends<MarkdownViewInternal, O.MarkdownView>>,
  Assert<Extends<MarkdownViewInternal, O.MarkdownFileInfo>>,
  Assert<Extends<MarkdownPreviewViewInternal, O.MarkdownPreviewView>>,
  Assert<Extends<MarkdownEditorComponent, O.MarkdownSubView>>,
  Assert<Extends<MarkdownPostProcessorContextInternal, O.MarkdownPostProcessorContext>>,
  Assert<Extends<InternalPluginInstance, O.Plugin>>,
  Assert<Extends<InternalPluginWrapper, O.Component>>,
  Assert<Extends<CustomCss, O.Component>>,
  Assert<Extends<AppInternal['secretStorage'], O.SecretStorage>>,
  // The registry's typed statics have the official signatures.
  Assert<Extends<MarkdownPostProcessorRegistry['registerPostProcessor'], (typeof O.MarkdownPreviewRenderer)['registerPostProcessor']>>,
  Assert<Extends<MarkdownPostProcessorRegistry['unregisterPostProcessor'], (typeof O.MarkdownPreviewRenderer)['unregisterPostProcessor']>>,
];

// ---------------------------------------------------------------------------------------------
// 2. Events: official overloads survive, undocumented names are typed, any other name is accepted
// ---------------------------------------------------------------------------------------------

type OnCall<Name extends string, Args extends unknown[]> = (name: Name, callback: (...args: Args) => unknown, ctx?: unknown) => O.EventRef;

export type EventSurface = [
  Assert<Extends<WorkspaceInternal['on'], O.Workspace['on']>>,
  Assert<Extends<VaultInternal['on'], O.Vault['on']>>,
  Assert<Extends<MetadataCacheInternal['on'], O.MetadataCache['on']>>,
  // Undocumented host events [PL §6.10-6.11, PS §4.6].
  Assert<Extends<WorkspaceInternal['on'], OnCall<'layout-ready', []>>>,
  Assert<Extends<WorkspaceInternal['on'], OnCall<'css-change', [info?: { source?: string }]>>>,
  Assert<Extends<WorkspaceInternal['on'], OnCall<'editor-change', [editor: O.Editor, info: O.MarkdownView | O.MarkdownFileInfo]>>>,
  Assert<Extends<WorkspaceInternal['on'], OnCall<'post-processor-change', []>>>,
  Assert<Extends<VaultInternal['on'], OnCall<'config-changed', [key: string]>>>,
  Assert<Extends<VaultInternal['on'], OnCall<'raw', [path: string]>>>,
  // Plugin-defined names must be accepted on every host Events object.
  Assert<Extends<WorkspaceInternal['on'], OnCall<'parse-style-settings', []>>>,
  Assert<Extends<WorkspaceInternal['on'], OnCall<'dataview:refresh-views', unknown[]>>>,
  Assert<Extends<MetadataCacheInternal['on'], OnCall<'dataview:index-ready', unknown[]>>>,
  Assert<Extends<VaultInternal['on'], OnCall<'anything-a-plugin-invents', unknown[]>>>,
  Assert<Extends<AppInternal['commands']['on'], O.Events['on']>>,
  Assert<Extends<AppInternal['plugins']['on'], O.Events['on']>>,
  Assert<Extends<AppInternal['internalPlugins']['on'], O.Events['on']>>,
  Assert<Extends<AppInternal['viewRegistry']['on'], O.Events['on']>>,
  Assert<Extends<AppInternal['metadataTypeManager']['on'], O.Events['on']>>,
];

// ---------------------------------------------------------------------------------------------
// 3. Workspace boot nullability
// ---------------------------------------------------------------------------------------------

export type WorkspacePhases = [
  Assert<Extends<WorkspaceInternal, WorkspaceAnyPhase>>,
  Assert<Extends<WorkspaceBeforeLayout, WorkspaceAnyPhase>>,
  Assert<Equal<WorkspaceBeforeLayout['rootSplit'], null>>,
  Assert<Equal<WorkspaceBeforeLayout['leftSplit'], null>>,
  Assert<Equal<WorkspaceBeforeLayout['rightSplit'], null>>,
  Assert<Equal<WorkspaceBeforeLayout['floatingSplit'], null>>,
  Assert<Equal<WorkspaceBeforeLayout['activeLeaf'], null>>,
  Assert<Equal<WorkspaceBeforeLayout['layoutReady'], false>>,
  // The ribbon exists in every phase.
  Assert<Extends<WorkspaceBeforeLayout['leftRibbon'], WorkspaceRibbonInternal>>,
  Assert<Extends<null, WorkspaceAnyPhase['rootSplit']>>,
  Assert<Extends<null, WorkspaceInternal['floatingSplit']>>,
];

// ---------------------------------------------------------------------------------------------
// 4. Owners' contracts fit each other
// ---------------------------------------------------------------------------------------------

export type CrossOwnerConsistency = [
  // workspace/ ↔ editor/: the suggest manager the workspace exposes is the one editor/ builds.
  Assert<Equal<WorkspaceInternal['editorSuggest'], EditorSuggestManager>>,
  Assert<Equal<WorkspaceParts['editorSuggest'], EditorSuggestManager>>,
  Assert<Extends<InstanceType<AppConstructors['EditorSuggestManager']>, WorkspaceParts['editorSuggest']>>,
  Assert<Extends<EditorSuggestInternal<unknown>, EditorSuggestManager['suggests'][number]>>,
  // editor/ ↔ markdown/: MarkdownView can own both of its modes, and both satisfy the shared mode interface.
  Assert<Extends<MarkdownViewInternal, MarkdownEditorOwner>>,
  Assert<Extends<MarkdownViewInternal, MarkdownPreviewOwner>>,
  Assert<Extends<MarkdownEditorComponent, MarkdownViewMode>>,
  Assert<Extends<MarkdownPreviewViewInternal, MarkdownViewMode>>,
  Assert<Extends<InstanceType<MarkdownPreviewViewConstructor>, MarkdownViewInternal['previewMode']>>,
  Assert<Extends<InstanceType<MarkdownPreviewViewConstructor>, MarkdownViewInternal['modes']['preview']>>,
  Assert<Extends<InstanceType<MarkdownEditorConstructor>, MarkdownViewInternal['editMode']>>,
  Assert<Extends<MarkdownViewInternal['editMode'], MarkdownViewInternal['modes']['source']>>,
  Assert<Extends<MarkdownViewInternal['editor'], MarkdownEditorComponent['editor']>>,
  Assert<Extends<ConstructorParameters<MarkdownPreviewViewConstructor>, [owner: MarkdownPreviewOwner]>>,
  // Kanban's constructor arguments: (app, containerEl, owner) and nothing else.
  Assert<Equal<ConstructorParameters<MarkdownEditorConstructor>['length'], 3>>,
  // editor/ ↔ markdown/: the `md` embed is a valid embed component and a valid editor owner.
  Assert<Extends<MarkdownEmbed, EmbedComponent>>,
  Assert<Extends<MarkdownEmbed, MarkdownEditorOwner>>,
  Assert<Extends<(context: Parameters<EmbedCreator>[0], file: O.TFile | null, subpath: string) => MarkdownEmbed, EmbedCreator>>,
  Assert<Extends<NonNullable<MarkdownEmbed['editMode']>, InstanceType<MarkdownEditorConstructor>>>,
  // ui/ ↔ editor/: EditorSuggest builds on the popover base.
  Assert<Extends<EditorSuggestInternal<string>, PopoverSuggestInternal<string>>>,
  // plugin/ ↔ everyone: what the manager stores is what a plugin instance is.
  Assert<Extends<PluginInternal, AppInternal['plugins']['plugins'][string]>>,
  Assert<Extends<PluginManifestInternal, ConstructorParameters<typeof O.Plugin>[1]>>,
  Assert<Extends<CommandInternal, Parameters<AppInternal['commands']['addCommand']>[0]>>,
  Assert<Extends<PluginSettingTabInternal, Parameters<SettingModal['addSettingTab']>[0]>>,
  Assert<Extends<ReturnType<InternalPluginDefinition['create']>, O.Plugin>>,
  Assert<Extends<InternalPluginInstance, ReturnType<InternalPluginDefinition['create']>>>,
  Assert<Extends<InternalPluginDefinition, Parameters<InternalPluginManagerBoot['loadPlugin']>[0]>>,
  Assert<Extends<ReturnType<InternalPluginManagerBoot['loadPlugin']>, AppInternal['internalPlugins']['plugins'][string]>>,
  // vault/ ↔ plugin/: the prefetch boot.ts hands over is what the adapter takes.
  Assert<Extends<Awaited<ConstructorParameters<AppConstructor>[0]['configFiles']>, Parameters<HttpAdapterBoot['prime']>[0]>>,
  Assert<Extends<Awaited<ConstructorParameters<AppConstructor>[0]['tree']>, Parameters<VaultBoot['populate']>[0]>>,
  Assert<Extends<InstanceType<AppConstructors['HttpAdapter']>, ConstructorParameters<AppConstructors['Vault']>[1]>>,
  Assert<Extends<AppInternal['dom']['workspaceEl'], WorkspaceParts['containerEl']>>,
  Assert<Extends<AppInternal['dom']['statusBarEl'], ConstructorParameters<AppConstructors['StatusBar']>[1]>>,
  Assert<Extends<AppInternal['scope'], ConstructorParameters<AppConstructors['Keymap']>[0]>>,
];

// ---------------------------------------------------------------------------------------------
// 5. Every constructor yields what AppInternal declares, plus its boot methods
// ---------------------------------------------------------------------------------------------

type Built<K extends keyof AppConstructors> = InstanceType<AppConstructors[K]>;

export type ConstructionMatchesApp = [
  Assert<Extends<Built<'EmbedRegistry'>, AppInternal['embedRegistry']>>,
  Assert<Extends<Built<'ViewRegistry'>, AppInternal['viewRegistry']>>,
  Assert<Extends<Built<'Scope'>, AppInternal['scope']>>,
  Assert<Extends<Built<'Keymap'>, AppInternal['keymap'] & KeymapBoot>>,
  Assert<Extends<Built<'CommandManager'>, AppInternal['commands']>>,
  Assert<Extends<Built<'HotkeyManager'>, AppInternal['hotkeyManager'] & HotkeyManagerBoot>>,
  Assert<Extends<Built<'DragManager'>, AppInternal['dragManager']>>,
  Assert<Extends<Built<'CustomCss'>, AppInternal['customCss']>>,
  Assert<Extends<Built<'RenderContext'>, AppInternal['renderContext']>>,
  Assert<Extends<Built<'SecretStorage'>, AppInternal['secretStorage'] & SecretStorageBoot>>,
  Assert<Extends<Built<'AppCli'>, AppInternal['cli']>>,
  Assert<Extends<Built<'HttpAdapter'>, AppInternal['vault']['adapter'] & HttpAdapterBoot>>,
  Assert<Extends<Built<'Vault'>, AppInternal['vault'] & VaultBoot>>,
  Assert<Extends<Built<'EditorSuggestManager'>, AppInternal['workspace']['editorSuggest']>>,
  Assert<Extends<Built<'Workspace'>, AppInternal['workspace'] & WorkspaceBoot>>,
  Assert<Extends<Built<'FileManager'>, AppInternal['fileManager']>>,
  Assert<Extends<Built<'StatusBar'>, AppInternal['statusBar']>>,
  Assert<Extends<Built<'MetadataCache'>, AppInternal['metadataCache'] & MetadataCacheBoot>>,
  Assert<Extends<Built<'MetadataTypeManager'>, AppInternal['metadataTypeManager'] & MetadataTypeManagerBoot>>,
  Assert<Extends<Built<'FoldManager'>, AppInternal['foldManager']>>,
  Assert<Extends<Built<'InternalPluginManager'>, AppInternal['internalPlugins'] & InternalPluginManagerBoot>>,
  Assert<Extends<Built<'PluginManager'>, AppInternal['plugins'] & PluginManagerBoot>>,
  Assert<Extends<Built<'SettingModal'>, AppInternal['setting']>>,
  Assert<Extends<Built<'MobileToolbar'>, AppInternal['mobileToolbar']>>,
  Assert<Extends<Built<'MobileNavbar'>, AppInternal['mobileNavbar']>>,
  Assert<Extends<Built<'MobileTabSwitcher'>, AppInternal['mobileTabSwitcher']>>,
  Assert<Extends<Built<'MobileQuickActions'>, AppInternal['mobileQuickActions']>>,
  Assert<Extends<InstanceType<AppConstructor>, AppInternal & AppBoot>>,
  Assert<Equal<ConstructorParameters<AppConstructor>[1], AppParts>>,
  // Exactly the 27 classes of the construction list in design/seams.md.
  Assert<Equal<UnionSize<keyof AppConstructors>, 27>>,
  // Every owner's registrar has the shared shape, and the registrar table is keyed by owner folder.
  Assert<Equal<UiBuiltins, BuiltinRegistrar>>,
  Assert<Equal<WorkspaceBuiltins, BuiltinRegistrar>>,
  Assert<Equal<MarkdownBuiltins, BuiltinRegistrar>>,
  Assert<Equal<EditorBuiltins, BuiltinRegistrar>>,
  Assert<Equal<PluginBuiltins, BuiltinRegistrar>>,
  Assert<Equal<keyof AppParts['builtins'], OwnerFolder>>,
  Assert<Equal<UnionSize<OwnerFolder>, 7>>,
];

// ---------------------------------------------------------------------------------------------
// 6. Members the specs list as used by the acceptance plugins exist
// ---------------------------------------------------------------------------------------------

/** The 34 `app.*` members outside the public typings [PS §4.5, second table]. */
type AcceptanceAppMembers =
  | 'plugins.plugins'
  | 'internalPlugins.plugins'
  | 'vault.getConfig'
  | 'internalPlugins.getPluginById'
  | 'plugins.getPlugin'
  | 'foldManager'
  | 'isMobile'
  | 'dragManager'
  | 'vault.adapter.basePath'
  | 'metadataCache.getBacklinksForFile'
  | 'plugins.enabledPlugins'
  | 'vault.getAvailablePathForAttachments'
  | 'mobileToolbar'
  | 'commands.executeCommandById'
  | 'fileManager.createNewMarkdownFile'
  | 'setting.close'
  | 'appId'
  | 'metadataTypeManager'
  | 'mobileNavbar'
  | 'openWithDefaultApp'
  | 'commands.removeCommand'
  | 'fileManager.promptForFileDeletion'
  | 'internalPlugins.getEnabledPluginById'
  | 'metadataCache.isUserIgnored'
  | 'vault.adapter.fs'
  | 'vault.config'
  | 'vault.exists'
  | 'vault.getAbstractFileByPathInsensitive'
  | 'vault.getAvailablePath'
  | 'workspace.editorSuggest'
  | 'workspace.floatingSplit'
  | 'workspace.handleExternalLinkContextMenu'
  | 'workspace.registerHoverLinkSource'
  | 'workspace.unregisterHoverLinkSource';

/** Longer chains into internals and members reached through `Plugin.addX` / `registerX` [PS §4.5 chains, PL §5.3, §6]. */
type AcceptanceChains =
  | 'foldManager.load'
  | 'foldManager.save'
  | 'dragManager.draggable'
  | 'mobileToolbar.update'
  | 'mobileNavbar.containerEl'
  | 'vault.adapter.fs.uri'
  | 'workspace.editorSuggest.suggests'
  | 'workspace.editorSuggest.addSuggest'
  | 'workspace.editorSuggest.removeSuggest'
  | 'workspace.editorExtensions'
  | 'workspace.leftRibbon.addRibbonItemButton'
  | 'workspace.leftRibbon.removeRibbonAction'
  | 'workspace.protocolHandler.register'
  | 'workspace.protocolHandler.unregister'
  | 'workspace.hoverLinkSources'
  | 'workspace.onLayoutReadyCallbacks'
  | 'workspace._activeEditor'
  | 'workspace.unsetActiveEditor'
  | 'plugins.loadingPluginId'
  | 'plugins.manifests'
  | 'plugins.enablePluginAndSave'
  | 'plugins.isEnabled'
  | 'plugins.setEnable'
  | 'commands.commands'
  | 'commands.editorCommands'
  | 'commands.addCommand'
  | 'commands.executeCommand'
  | 'setting.open'
  | 'setting.openTabById'
  | 'setting.addSettingTab'
  | 'setting.removeSettingTab'
  | 'viewRegistry.registerView'
  | 'viewRegistry.unregisterView'
  | 'viewRegistry.registerExtensions'
  | 'viewRegistry.unregisterExtensions'
  | 'embedRegistry.embedByExtension'
  | 'customCss.styleEl'
  | 'cli.handlers'
  | 'cli.registerHandler'
  | 'cli.unregisterHandler'
  | 'statusBar.registerStatusBarItem'
  | 'metadataTypeManager.getAllProperties'
  | 'metadataTypeManager.setType'
  | 'hotkeyManager.addDefaultHotkeys'
  | 'hotkeyManager.removeDefaultHotkeys'
  | 'dom.appContainerEl'
  | 'dom.horizontalMainContainerEl'
  | 'dom.workspaceEl'
  | 'dom.statusBarEl'
  | 'api'
  | 'events';

/** Own properties observed on the app object [PL §4.1, §6.9]. */
type ObservedAppProperties =
  | 'embedRegistry'
  | 'viewRegistry'
  | 'title'
  | 'appId'
  | 'keymap'
  | 'scope'
  | 'commands'
  | 'hotkeyManager'
  | 'dragManager'
  | 'dom'
  | 'customCss'
  | 'shareReceiver'
  | 'renderContext'
  | 'secretStorage'
  | 'cli'
  | 'vault'
  | 'workspace'
  | 'fileManager'
  | 'statusBar'
  | 'metadataCache'
  | 'metadataTypeManager'
  | 'foldManager'
  | 'internalPlugins'
  | 'plugins'
  | 'setting'
  | 'mobileToolbar'
  | 'mobileNavbar'
  | 'mobileTabSwitcher'
  | 'mobileQuickActions'
  | 'nextFrameEvents'
  | 'nextFrameTimer'
  | 'isMobile'
  | 'lastEvent';

export type SpecCoverage = [
  Assert<Equal<UnionSize<AcceptanceAppMembers>, 34>>,
  Assert<Equal<MissingPaths<AppInternal, AcceptanceAppMembers>, never>>,
  Assert<Equal<MissingPaths<AppInternal, AcceptanceChains>, never>>,
  Assert<Equal<Exclude<ObservedAppProperties, keyof AppInternal>, never>>,
  // Instance-level internals [PS §5].
  Assert<Equal<MissingPaths<EditorInternal, 'cm' | 'editorComponent' | 'activeCM' | 'containerEl'>, never>>,
  Assert<Equal<MissingPaths<WorkspaceLeafInternal, 'id' | 'rebuildView' | 'detach' | 'setViewState'>, never>>,
  Assert<Equal<MissingPaths<ComponentInternal, '_loaded' | '_events' | '_children'>, never>>,
  Assert<Equal<MissingPaths<EditorSuggestInternal<unknown>, 'suggestEl' | 'updatePosition' | 'context'>, never>>,
  Assert<Equal<MissingPaths<MarkdownViewInternal, 'editMode' | 'sourceMode' | 'modes' | 'currentMode' | 'previewMode' | 'editor'>, never>>,
  Assert<Equal<MissingPaths<MarkdownPostProcessorContextInternal, 'el' | 'containerEl' | 'promises' | 'replace' | 'replaceCode' | 'displayMode'>, never>>,
  Assert<Equal<MissingPaths<CommandInternal, 'showOnMobileToolbar' | 'allowPreview' | 'allowProperties' | 'checkCallback'>, never>>,
  Assert<
    Equal<
      MissingPaths<
        MarkdownPostProcessorRegistry,
        | 'postProcessors'
        | 'codeBlockPostProcessors'
        | 'recyclers'
        | 'registerPostProcessor'
        | 'unregisterPostProcessor'
        | 'registerCodeBlockPostProcessor'
        | 'unregisterCodeBlockPostProcessor'
        | 'createCodeBlockPostProcessor'
        | 'registerRecycler'
        | 'unregisterRecycler'
        | 'registerDomEvents'
        | 'belongsToMe'
      >,
      never
    >
  >,
  // Shapes callers rely on [PS §4.5].
  Assert<Extends<AppInternal['plugins']['enabledPlugins'], { has(id: string): boolean }>>,
  Assert<Extends<InternalPluginWrapper, { enabled: boolean; instance: object }>>,
  Assert<Extends<ReturnType<AppInternal['internalPlugins']['getEnabledPluginById']>, InternalPluginInstance | null>>,
  Assert<Extends<ReturnType<AppInternal['plugins']['getPlugin']>, O.Plugin | null>>,
  Assert<Extends<ReturnType<AppInternal['vault']['getAvailablePath']>, string>>,
  Assert<Extends<ReturnType<AppInternal['commands']['executeCommandById']>, boolean>>,
  Assert<Extends<AppInternal['isMobile'], boolean>>,
  Assert<Extends<AppInternal['appId'], string>>,
];

// ---------------------------------------------------------------------------------------------
// 7. Core plugin ids
// ---------------------------------------------------------------------------------------------

export type CorePlugins = [
  Assert<Equal<UnionSize<CorePluginId>, 30>>,
  Assert<Equal<UnionSize<CorePluginDefaultOnId>, 21>>,
  Assert<Extends<CorePluginDefaultOnId, CorePluginId>>,
  Assert<Extends<keyof CorePluginInstanceMembers, CorePluginId>>,
  Assert<Equal<InternalPluginDefinition['id'], CorePluginId>>,
];

// ---------------------------------------------------------------------------------------------
// 8. Narrowing helper: one overload per public type, and no public type falls into an earlier one
// ---------------------------------------------------------------------------------------------

type AsInternalOverloads = typeof asInternal extends {
  (value: infer A1): infer R1;
  (value: infer A2): infer R2;
  (value: infer A3): infer R3;
  (value: infer A4): infer R4;
  (value: infer A5): infer R5;
}
  ? [[A1, R1], [A2, R2], [A3, R3], [A4, R4], [A5, R5]]
  : never;

export type NarrowingHelpers = [
  Assert<Equal<AsInternalOverloads[0], [O.App, AppInternal]>>,
  Assert<Equal<AsInternalOverloads[1], [O.WorkspaceLeaf, WorkspaceLeafInternal]>>,
  Assert<Equal<AsInternalOverloads[2], [O.MarkdownView, MarkdownViewInternal]>>,
  Assert<Equal<AsInternalOverloads[3], [O.Editor, EditorInternal]>>,
  Assert<Equal<AsInternalOverloads[4], [O.Plugin, PluginInternal]>>,
  Assert<Not<Extends<O.WorkspaceLeaf, O.App>>>,
  Assert<Not<Extends<O.MarkdownView, O.App | O.WorkspaceLeaf>>>,
  Assert<Not<Extends<O.Editor, O.App | O.WorkspaceLeaf | O.MarkdownView>>>,
  Assert<Not<Extends<O.Plugin, O.App | O.WorkspaceLeaf | O.MarkdownView | O.Editor>>>,
];
