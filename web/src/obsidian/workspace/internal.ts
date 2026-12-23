// Seams owned by workspace/: the workspace's undocumented members, ribbon, leaves, view registry,
// protocol handler, status bar, drag manager and the mobile navigation objects.
// Types only. Spec references: PL = design/compat/plugin-loader.md, ED = editor.md,
// PS = plugin-surface.md, DC = dom-and-css.md, VF = vault-format.md, GD = globals-and-dom.md,
// ARCH = design/architecture.md.
// "LOAD PATH" marks a member that an acceptance plugin reaches before its `onload` has settled.
import type { Extension } from '@codemirror/state';
import type * as O from 'obsidian';
import type { EditorSuggestManager } from '../editor/internal';
import type { AppInternal, EventsOn } from '../internal';

// ---------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------

/** Argument of the undocumented `hover-link` event, as Kanban builds it [PS §5; plugins: Kanban call site]. */
export interface HoverLinkEvent {
  /** The mouse event that started the hover [PS §5]. */
  event: MouseEvent;
  /** Hover source id: a built-in one (`preview`, `editor`, …) or one registered with `registerHoverLinkSource` [PS §5]. */
  source: string;
  /** Receives the `hoverPopover` [PS §5]. */
  hoverParent: O.HoverParent;
  /** The link element [PS §5]. */
  targetEl: HTMLElement | null;
  /** Link as written, subpath included [PS §5]. */
  linktext: string;
  /** Path the link is resolved against [PS §5]. */
  sourcePath?: string;
  /** Optional ephemeral state for the preview; not in the observed call [PS §5]. */
  state?: unknown;
}

/**
 * Workspace events with their argument lists: the public ones, then the undocumented ones the
 * observed app registers [PL §6.11, ED §3.4]. Plugins also use names of their own on the workspace
 * (`dataview:refresh-views`, `templater:*`, `parse-style-settings`, `settings-search-loaded`,
 * `periodic-notes:settings-updated`, `link-hover`); nothing in the host listens to those [PS §4.6, §5].
 */
export interface WorkspaceEventMap {
  // Public (typings).
  /** Public (typings). */
  'quick-preview': [file: O.TFile, data: string];
  /** Public (typings). */
  resize: [];
  /** `activeLeaf` already points at the new leaf; `_activeEditor` was reset just before [ED §3.3]. */
  'active-leaf-change': [leaf: O.WorkspaceLeaf | null];
  /** After layout load `activeLeaf` is non-null whenever this fires (Calendar destructures it) [PL §7.3]. */
  'file-open': [file: O.TFile | null];
  /** Debounced 10 ms; the first one comes after the `onLayoutReady` callbacks [PL §4.1, §4.4]. */
  'layout-change': [];
  /** Public (typings); never fired: HakDoc has no pop-out windows [GD §13]. */
  'window-open': [win: O.WorkspaceWindow, window: Window];
  /** Public (typings); never fired. */
  'window-close': [win: O.WorkspaceWindow, window: Window];
  /**
   * Fired by `customCss` after theme/snippet styles changed and by `App` after a theme-class or font
   * change. Style Settings triggers it itself with `{ source: 'style-settings' }` and ignores events
   * carrying that source, so host triggers pass no argument [PL §6.5, PS §3.7].
   */
  'css-change': [info?: { source?: string }];
  /** Calendar and Copilot trigger it themselves, with `source` strings of their own and a `null` leaf [PL §7.3]. */
  'file-menu': [menu: O.Menu, file: O.TAbstractFile, source: string, leaf?: O.WorkspaceLeaf | null];
  /** Public (typings). */
  'files-menu': [menu: O.Menu, files: O.TAbstractFile[], source: string, leaf?: O.WorkspaceLeaf | null];
  /** Public (typings). */
  'url-menu': [menu: O.Menu, url: string];
  /** Fired by the edit component between the host items and its own `onMenu` hook [ED §3.4]. */
  'editor-menu': [menu: O.Menu, editor: O.Editor, info: O.MarkdownView | O.MarkdownFileInfo];
  /** Fired by the edit component for every view update with `docChanged`; not when the state is recreated [ED §3.4]. */
  'editor-change': [editor: O.Editor, info: O.MarkdownView | O.MarkdownFileInfo];
  /** Public (typings). */
  'property-menu': [menu: O.Menu, properties: string[], source: string];
  /** Only if not already default-prevented [ED §3.4]. */
  'editor-paste': [evt: ClipboardEvent, editor: O.Editor, info: O.MarkdownView | O.MarkdownFileInfo];
  /** External data only [ED §3.4]. */
  'editor-drop': [evt: DragEvent, editor: O.Editor, info: O.MarkdownView | O.MarkdownFileInfo];
  /** Public (typings); never fired in a browser tab. */
  quit: [tasks: O.Tasks];

  // Undocumented, with observed arguments.
  /** Fired once by `markLayoutReady`, after `layoutReady` became true and before the callback queue drains. Calendar listens [PL §4.4, PS §3.4]. */
  'layout-ready': [];
  /** Fired by `registerHoverLinkSource` / `unregisterHoverLinkSource` [PL §5.3]. */
  'hover-link-sources-changed': [];
  /**
   * Fired by plugin/: `Plugin.registerMarkdownPostProcessor` and `registerMarkdownCodeBlockProcessor`
   * trigger it once after registering and once more from their cleanup. The static registry
   * (`MarkdownPreviewRenderer`) has no `app` and never triggers it. Reading views re-render [PL §5.3].
   */
  'post-processor-change': [];
  /** Triggered by anything that shows a link (Kanban does); the `page-preview` core plugin opens the popover [PS §5]. */
  'hover-link': [info: HoverLinkEvent];
  /** View update with `selectionSet`, a user doc change, or `focusChanged`; fired by the edit component [ED §3.4]. */
  'editor-selection-change': [editor: O.Editor, info: O.MarkdownView | O.MarkdownFileInfo];
  /** Editor or preview scrolled; markdown embeds pass the embed object instead [ED §3.4]. */
  'markdown-scroll': [view: O.MarkdownView | O.MarkdownFileInfo];

  // Undocumented, observed by name only [PL §6.11].
  /** Observed by name only [PL §6.11]. */
  'leaf-menu': unknown[];
  /** Observed by name only [PL §6.11]. */
  'tab-group-menu': unknown[];
  /** Observed by name only [PL §6.11]. */
  'markdown-viewport-menu': unknown[];
  /** Observed by name only [PL §6.11]. */
  'receive-text-menu': unknown[];
  /** Observed by name only [PL §6.11]. */
  'receive-files-menu': unknown[];
  /** Observed by name only [PL §6.11]. */
  'search:results-menu': unknown[];
  /** Observed by name only [PL §6.11]. */
  'window-frame-change': unknown[];
  /** Observed by name only [PL §6.11]. */
  swipe: unknown[];
}

// ---------------------------------------------------------------------------------------------
// Ribbon, leaf, protocol handler
// ---------------------------------------------------------------------------------------------

/** Entry of `leftRibbon.items`; removing an action deletes only `buttonEl` and `callback` so order and hidden state persist [PL §5.3]. */
export interface RibbonItem {
  /** `<plugin id>:<title>`; key of `left-ribbon.hiddenItems` in the layout file [VF §1.6]. */
  id: string;
  /** Icon id [PL §5.3]. */
  icon: string;
  /** Tooltip and `aria-label` [PL §5.3]. */
  title: string;
  /** Deleted when the action is removed [PL §5.3]. */
  callback?: (evt: MouseEvent) => unknown;
  /** From `left-ribbon.hiddenItems` [VF §1.6]. */
  hidden: boolean;
  /** Deleted when the action is removed [PL §5.3]. */
  buttonEl?: HTMLElement;
}

/** `workspace.leftRibbon` / `rightRibbon` [PL §6.11, DC §3.1]. */
export interface WorkspaceRibbonInternal extends O.WorkspaceRibbon {
  /** In ribbon order; entries of removed actions stay [PL §5.3]. */
  items: RibbonItem[];
  /** Observed on desktop: `div.workspace-ribbon.side-dock-ribbon.mod-primary`; on the mobile profile the strip is `div.side-dock-ribbon.mod-primary.workspace-drawer-ribbon` inside the left drawer [PL §6.11, DC §9]. */
  containerEl: HTMLElement;
  /** `div.side-dock-actions` [PL §6.11]. */
  ribbonItemsEl: HTMLElement;
  /** `div.side-dock-settings` [PL §6.11]. */
  ribbonSettingEl: HTMLElement;
  /** Creates and appends `div.clickable-icon.side-dock-ribbon-action` with `aria-label`, right tooltip, 300 ms delay; returns it [PL §5.3, DC §3.1]. LOAD PATH (`Plugin.addRibbonIcon`: Voice, Templater, Kanban, Copilot). */
  addRibbonItemButton(id: string, icon: string, title: string, callback: (evt: MouseEvent) => unknown): HTMLElement;
  /** Detaches the button and deletes `buttonEl`/`callback` from the entry [PL §5.3]. */
  removeRibbonAction(id: string): void;
  /** Builds a button without registering an item; observed by name and arity only [PL §6.11]. */
  makeRibbonItemButton(icon: string, title: string, callback: (evt: MouseEvent) => unknown): HTMLElement;
  /** Applies `left-ribbon` of the layout file (`{ hiddenItems }`) [VF §1.6]. */
  load(data: unknown): void;
  /** The `left-ribbon` value of the layout file [VF §1.6]. */
  serialize(): { hiddenItems: Record<string, boolean> };
  /** Observed by name and arity only [PL §6.11]. */
  show(): void;
  /** Observed by name and arity only [PL §6.11]. */
  hide(): void;
}

/**
 * Instance-level leaf members beyond the typings. Kanban wraps `WorkspaceLeaf.prototype.detach` and
 * `.setViewState` in place: both must be real prototype methods that every code path goes through,
 * including layout restore and `openFile` [PS §3.6].
 */
export interface WorkspaceLeafInternal extends O.WorkspaceLeaf {
  /** 16 lower-case hex characters; saved as the node id and looked up by `getLeafById`. Kanban keys state by it [PS §5, VF §1.6]. */
  id: string;
  /** Recreates the view with the same view state; Dataview calls it on the active Markdown leaf [PS §4.5 probes]. */
  rebuildView(): Promise<void> | void;
  /** Re-reads the view's display text, icon and type into the tab header and the view header; a view calls it when one of them changed [DC §3.3, §3.4]. */
  updateHeader(): void;
}

/** `workspace.protocolHandler` (singular) [PL §6.11]. */
export interface ProtocolHandler extends O.Events {
  /** Action name → the single handler; receives the parameter object, which includes `action` [PL §6.11]. */
  handlers: Map<string, O.ObsidianProtocolHandler>;
  /** Throws `Action "<action>" is already registered as a handler.` [PL §5.3]. LOAD PATH (`Plugin.registerObsidianProtocolHandler`: Copilot). */
  register(action: string, handler: O.ObsidianProtocolHandler): void;
  /** Removes only if the stored handler is this one [PL §6.11]. */
  unregister(action: string, handler: O.ObsidianProtocolHandler): void;
  /** Runs the handler for `params.action`; an unknown action shows a notice [VF §5.7]. */
  dispatch(params: O.ObsidianProtocolData): void;
}

// ---------------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------------

/**
 * The header elements of an `ItemView` beyond the typings. The names are own properties observed on
 * a `MarkdownView` instance [ED §3.1]; that `ItemView` is the class that builds them, and which
 * element each one is, is our reading of the header tree in DC §3.4 and §9 (the names are observed,
 * the mapping is not). Subclasses in other folders (editor/'s `MarkdownView`, core plugin views)
 * read them from this base class and never create them; plugin/'s editor-command wrapper reads
 * `titleEl` to see whether the title has focus [ED §3.3].
 */
export interface ItemViewHeader {
  /** `div.view-header`, child 0 of `containerEl`; `contentEl` is child 1 [DC §3.4]. Observed by name only [ED §3.1]. */
  headerEl: HTMLElement;
  /** `div.view-header-title-container` [DC §3.4]. Observed by name only [ED §3.1]. */
  titleContainerEl: HTMLElement;
  /** `div.view-header-title-parent`, the breadcrumbs [DC §3.4]. Observed by name only [ED §3.1]. */
  titleParentEl: HTMLElement;
  /** `div.view-header-title`; editor commands are unavailable while it has focus [DC §3.4, ED §3.3]. Observed by name only [ED §3.1]. */
  titleEl: HTMLElement;
  /** `div.view-actions`; the public `addAction` inserts its button as the first child [DC §3.4]. Observed by name only [ED §3.1]. */
  actionsEl: HTMLElement;
  /** The "back" button in `div.view-header-nav-buttons` [DC §3.4]. Observed by name only [ED §3.1]. */
  backButtonEl: HTMLElement;
  /** The "forward" button next to `backButtonEl` [DC §3.4]. Observed by name only [ED §3.1]. */
  forwardButtonEl: HTMLElement;
  /** The "More options" action in `actionsEl` [DC §3.4]. Observed by name only [ED §3.1]. */
  moreOptionsButtonEl: HTMLElement;
  /** The sidebar toggle that is the mobile-only first child of `div.view-header-left` [DC §9]. Observed by name only [ED §3.1]. */
  leftSidebarToggleEl: HTMLElement;
}

/** `ItemView` as workspace/ implements it: the official class plus {@link ItemViewHeader}. */
export interface ItemViewInternal extends O.ItemView, ItemViewHeader {}

// ---------------------------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------------------------

/** Queue entry of `onLayoutReadyCallbacks`; `pluginId` is `app.plugins.loadingPluginId` at registration [PL §4.4]. */
export interface LayoutReadyCallback {
  /** Names the plugin in the error notice when the callback throws [PL §4.4]. */
  pluginId: string | null;
  /** Run once, in registration order [PL §4.4]. */
  callback: () => unknown;
}

/**
 * `app.workspace` as the host sees it once the layout is loaded. The typings declare `leftSplit`,
 * `rightSplit` and `rootSplit` non-null and this interface has to stay assignable to them; at runtime
 * all three are `null` until `loadLayout` — see {@link WorkspaceAnyPhase}.
 */
export interface WorkspaceInternal extends O.Workspace {
  /** Public `on` plus the undocumented names plus arbitrary plugin-defined names. LOAD PATH (7 plugins subscribe during `onload`) [PL §6.11]. */
  on: O.Workspace['on'] & EventsOn<WorkspaceEventMap>;

  /** Narrowed: the ribbon exists from construction, before any split [PL §4.1, §6.11]. LOAD PATH (`addRibbonIcon`). */
  leftRibbon: WorkspaceRibbonInternal;
  /** Empty, kept for layout [DC §3]. */
  rightRibbon: WorkspaceRibbonInternal;

  /** `null` until the layout is loaded and always empty afterwards (no pop-outs); Kanban reads `floatingSplit?.children` in `onload` [PL §6.11, PS §4.5]. LOAD PATH (Kanban). */
  floatingSplit: O.WorkspaceFloating | null;
  /** Tab group holding the active leaf, or `null` [PL §6.11]. */
  activeTabGroup: O.WorkspaceTabs | null;

  /** Array until readiness, then `null`; `onLayoutReady` tests this, not `layoutReady` [PL §4.4]. LOAD PATH (7 plugins call `onLayoutReady` in `onload`). */
  onLayoutReadyCallbacks: LayoutReadyCallback[] | null;
  /** Promise for the whole callback drain; `null` before `markLayoutReady` [PL §4.4]. */
  layoutReadyCallbacksDone: Promise<void> | null;

  /** Id → `{display, defaultMod}` [PL §5.3, §6.11]. */
  hoverLinkSources: Record<string, O.HoverLinkSource>;
  /** Sets `hoverLinkSources[id]` and fires `hover-link-sources-changed` [PL §5.3]. LOAD PATH (Kanban calls it directly in `onload`). */
  registerHoverLinkSource(id: string, info: O.HoverLinkSource): void;
  /** Deletes the entry and fires `hover-link-sources-changed`; Kanban calls it in `onunload` [PL §5.3, PS §4.5]. */
  unregisterHoverLinkSource(id: string): void;

  /**
   * The array every Markdown editor spreads at the end of its dynamic extensions. Plugins register
   * an array, mutate it in place and call the public `updateOptions()`, so identity must be kept and
   * the array re-read on each rebuild [PL §5.3, ED §4.2]. LOAD PATH (`registerEditorExtension`: Dataview, Tasks, Copilot).
   */
  editorExtensions: Extension[];
  /** Pushes onto `editorExtensions`, then `updateOptions()`; what `Plugin.registerEditorExtension` calls [ED §4.2]. LOAD PATH (`registerEditorExtension`: Dataview, Tasks, Copilot). */
  registerEditorExtension(extension: Extension): void;
  /** Removes by identity, then `updateOptions()` [ED §4.2]. */
  unregisterEditorExtension(extension: Extension): void;

  /** The workspace-wide suggest manager, implemented by editor/ and handed in by `App` [PL §5.3, ED §4.3]. LOAD PATH (`registerEditorSuggest`: Tasks, Kanban). */
  editorSuggest: EditorSuggestManager;

  /** Backing field of the public `activeEditor` accessor: getter `_activeEditor ?? getActiveViewOfType(MarkdownView)`, setter ignores a `MarkdownView`; reset to `null` on every active-leaf change [ED §3.3]. */
  _activeEditor: O.MarkdownFileInfo | null;
  /** Clears `_activeEditor` when called without argument or with the current owner [ED §3.3]. */
  unsetActiveEditor(info?: O.MarkdownFileInfo): void;

  /** The `obsidian://` action table [PL §6.11]. */
  protocolHandler: ProtocolHandler;
  /** Absent in 1.15.1; optional alias of `protocolHandler.handlers` for older plugins [PL §8]. */
  protocolHandlers?: Map<string, O.ObsidianProtocolHandler>;
  /** `protocolHandler.register` [PL §6.11]. */
  registerObsidianProtocolHandler(action: string, handler: O.ObsidianProtocolHandler): void;
  /** `protocolHandler.unregister`; observed as the "unregister twin", arity assumed symmetric [PL §6.11]. */
  unregisterObsidianProtocolHandler(action: string, handler: O.ObsidianProtocolHandler): void;

  /** The root-split copies of the sidebar toggle buttons [DC §3.2]. */
  leftSidebarToggleButtonEl: HTMLElement;
  /** Right twin of `leftSidebarToggleButtonEl` [DC §3.2]. */
  rightSidebarToggleButtonEl: HTMLElement;

  /** Debounced helpers [PL §6.11]. `requestSaveLayout` is public. */
  requestResize: O.Debouncer<[], void>;
  /** Debounced 0 ms: `active-leaf-change` and `file-open` [PL §4.4, §6.11]. */
  requestActiveLeafEvents: O.Debouncer<[], void>;
  /** Observed by name only [PL §6.11]. */
  requestUpdateLayout: O.Debouncer<[], void>;
  /** Debounced 10 ms: `layout-change` [PL §4.4, §6.11]. */
  requestLayoutChangeEvents: O.Debouncer<[], void>;

  /** Observed by name only [PL §6.11]. */
  recentFileTracker: unknown;
  /** Observed by name only [PL §6.11]. */
  lastActiveFile: O.TFile | null;
  /** Observed by name only [PL §6.11]. */
  undoHistory: unknown;
  /** Observed by name only; a `Scope` whose parent is `app.scope` is the obvious reading [PL §6.11]. */
  scope: O.Scope;
  /** Observed by name only [PL §6.11]. */
  mobileFileInfos: unknown[];

  /** No-op kept for CodeMirror 5 era plugins [ED §3.4]. */
  iterateCodeMirrors(callback: (cm: unknown) => unknown): void;
  /** Observed by name and arity only [PL §6.11]. */
  getActiveFileView(): O.FileView | null;
  /** Observed by name and arity only [PL §6.11]. */
  getSideLeaf(side: unknown, split: unknown): O.WorkspaceLeaf | null;
  /** Observed by name and arity only [PL §6.11]. */
  getRecentFiles(options?: unknown): string[];
  /** Observed by name and arity only [PL §6.11]. */
  onLayoutChange(leaf?: unknown): void;
  /** Observed by name and arity only [PL §6.11]. */
  updateLayout(): void;
  /** Rebuilds the item tree from a layout object of the `workspace.json` shape [PL §6.11, VF §1.6]. */
  setLayout(layout: Record<string, unknown>): Promise<void>;
  /** Writes the layout file now [PL §6.11]. */
  saveLayout(): Promise<void>;
  /** Kanban calls `(menu, href)` after `menu.addSections(…)` [PS §4.5]. */
  handleExternalLinkContextMenu(menu: O.Menu, href: string): void;
}

/**
 * The same object with the nullability it really has over its whole life: the four splits are
 * `null` until `loadLayout` has run [PL §6.11, §9 item 16]. Host code that can run during a plugin's
 * `onload` (ribbon, `updateOptions`, `iterateAllLeaves`, `getLeavesOfType`, `detachLeavesOfType`,
 * `getLeaf`, `onLayoutReady`) must be written against this type; `anyPhase(workspace)` in
 * ../internal returns it.
 */
export type WorkspaceAnyPhase = Omit<WorkspaceInternal, 'leftSplit' | 'rightSplit' | 'rootSplit'> & {
  leftSplit: O.WorkspaceSidedock | O.WorkspaceMobileDrawer | null;
  rightSplit: O.WorkspaceSidedock | O.WorkspaceMobileDrawer | null;
  rootSplit: O.WorkspaceRoot | null;
};

/**
 * The exact state during every plugin's cold-start `onload`, i.e. before `loadLayout`
 * [PL §4.1 table]: no splits, no active leaf, the callback queue still open.
 */
export type WorkspaceBeforeLayout = Omit<
  WorkspaceAnyPhase,
  'leftSplit' | 'rightSplit' | 'rootSplit' | 'floatingSplit' | 'activeLeaf' | 'activeTabGroup' | 'layoutReady' | 'onLayoutReadyCallbacks'
> & {
  leftSplit: null;
  rightSplit: null;
  rootSplit: null;
  floatingSplit: null;
  activeLeaf: null;
  activeTabGroup: null;
  layoutReady: false;
  onLayoutReadyCallbacks: LayoutReadyCallback[];
};

/** Boot-phase calls `App` makes on the workspace, in phase order. */
export interface WorkspaceBoot {
  /**
   * Phase 7. Reads `workspace-mobile.json` on every device, because the profile is always mobile
   * [PL §7.4]; when that file is missing it imports `workspace.json` (which it never writes), and
   * without either it builds the default layout. Builds `leftSplit` and `rightSplit` (mobile drawers),
   * `rootSplit` (and an empty `floatingSplit`), applies `left-ribbon`, and sets `activeLeaf`, which is
   * never `null` afterwards. Only visible leaves get their real view; unregistered view types become
   * placeholders that keep their state. `layoutReady` stays `false` [PL §4.4, VF §1.6].
   *
   * The restore goes through the public methods plugins patch (`leaf.setViewState`,
   * `workspace.setActiveLeaf`). Exactly four events are held back until `markLayoutReady`:
   * `active-leaf-change`, `file-open`, `layout-change` and `resize`, because the two debounced
   * notifiers that fire them (`requestActiveLeafEvents`, `requestLayoutChangeEvents`) do nothing
   * while `layoutReady` is `false`. `trigger()` itself is never gated: `css-change`,
   * `hover-link-sources-changed` and every plugin-defined name are delivered at any time, also
   * during plugin `onload` [PL §4.1 event order, §5.3].
   */
  loadLayout(): Promise<void>;
  /**
   * Phase 8, synchronous part: sets `layoutReady = true`, schedules `layout-change` (10 ms) and the
   * active-leaf notification (0 ms), triggers `layout-ready`, sets `onLayoutReadyCallbacks = null`,
   * and starts draining the queue in registration order, one callback per macrotask. The drain's
   * promise is stored in `layoutReadyCallbacksDone` [PL §4.4]. From here on the view registry's
   * `view-registered` / `view-unregistered` events rebuild non-deferred leaves of that type.
   *
   * Listeners therefore see: `layout-ready` (inside this call) → `active-leaf-change` and
   * `file-open` (0 ms timer, armed before the drain's first zero-delay sleep) → the `onLayoutReady`
   * callbacks → `layout-change` (10 ms timer; later than the first callbacks, earlier than slow ones).
   */
  markLayoutReady(): void;
}

/** What `App` hands the workspace besides itself. */
export interface WorkspaceParts {
  /** `app.dom.workspaceEl` (`div.workspace`, not yet in the document); becomes `workspace.containerEl` [DC §3]. */
  containerEl: HTMLElement;
  /** Constructed by `App` from editor/'s class just before the workspace [DC §3]. */
  editorSuggest: EditorSuggestManager;
}

/**
 * `new Workspace(app, parts)`. Runs after the vault config is loaded, so it may read
 * `app.vault.getConfig`; it creates both ribbons (usable at once, placed in the drawer when the layout
 * loads), `protocolHandler`, an empty `editorExtensions`, the callback queue, and leaves the four
 * splits `null`.
 */
export type WorkspaceConstructor = new (app: AppInternal, parts: WorkspaceParts) => WorkspaceInternal & WorkspaceBoot;

// ---------------------------------------------------------------------------------------------
// View registry
// ---------------------------------------------------------------------------------------------

/** `app.viewRegistry` [PL §6.7]. Runtime export name `ViewRegistry` exists in the observed module [PL Appendix A]. */
export interface ViewRegistry extends O.Events {
  /** Events: `view-registered` (type), `view-unregistered` (type), `extensions-updated` [PL §6.7]. */
  on: EventsOn<{ 'view-registered': [type: string]; 'view-unregistered': [type: string]; 'extensions-updated': [] }>;
  /** View type → creator [PL §6.7]. */
  viewByType: Record<string, O.ViewCreator>;
  /** Extension without dot → view type [PL §6.7]. */
  typeByExtension: Record<string, string>;
  /** Throws `Attempting to register an existing view type "<type>"` [PL §5.3]. LOAD PATH (`Plugin.registerView`: Voice, Calendar, Kanban, Style Settings, Copilot). */
  registerView(type: string, viewCreator: O.ViewCreator): void;
  /** Deletes the type and fires `view-unregistered` [PL §6.7]. */
  unregisterView(type: string): void;
  /** Throws `Attempting to register an existing file extension "<ext>"` [PL §5.3]. */
  registerExtensions(extensions: string[], type: string): void;
  /** Deletes the extensions and fires `extensions-updated` [PL §6.7]. */
  unregisterExtensions(extensions: string[]): void;
  /** `registerView` plus `registerExtensions` [PL §6.7]. */
  registerViewWithExtensions(extensions: string[], type: string, viewCreator: O.ViewCreator): void;
  /** Creator or `undefined` [PL §6.7]. */
  getViewCreatorByType(type: string): O.ViewCreator | undefined;
  /** View type or `undefined` [PL §6.7]. */
  getTypeByExtension(extension: string): string | undefined;
  /** Whether an extension maps to a view type [PL §6.7]. */
  isExtensionRegistered(extension: string): boolean;
}

/** `new ViewRegistry()`; starts empty. Built-in types are added by the owners' registrars, never one an acceptance plugin registers [PL §6.7]. */
export type ViewRegistryConstructor = new () => ViewRegistry;

// ---------------------------------------------------------------------------------------------
// Status bar, drag manager, mobile navigation
// ---------------------------------------------------------------------------------------------

/** `app.statusBar` [PL §6.9, DC §3.5]. */
export interface StatusBar {
  /** `app.dom.statusBarEl` (`div.status-bar`); in the DOM but not displayed on the mobile profile [PL §7.2]. */
  containerEl: HTMLElement;
  /** Appends and returns an empty `div.status-bar-item`; `Plugin.addStatusBarItem` adds the `plugin-<id>` class [PL §5.3]. */
  registerStatusBarItem(): HTMLElement;
}

/** `new StatusBar(app, containerEl)` with `app.dom.statusBarEl`. */
export type StatusBarConstructor = new (app: AppInternal, containerEl: HTMLElement) => StatusBar;

/** `app.dragManager.draggable`: what is being dragged inside the app, read on drop [PS §4.5]. */
export interface Draggable {
  /** `'file'`, `'files'` and "…" are what the spec names; `'link'` is what `dragLink` produces [PS §4.5]. */
  type: string;
  /** For `type: 'file'` [PS §4.5]. */
  file?: O.TAbstractFile;
  /** For `type: 'files'` [PS §4.5]. */
  files?: O.TAbstractFile[];
  /** For `type: 'link'`; our name, the observed shape stops at `type`, `file`, `files` [PS §4.5]. */
  linktext?: string;
}

/** `app.dragManager` [PL §6.9, PS §4.5]. Only `draggable` is specified; the two methods are Copilot's call forms. */
export interface DragManager {
  /** Kanban reads `draggable?.type`, `.file`, `.files` in its drop/paste handling; `null` when nothing is dragged [PS §4.5]. */
  draggable: Draggable | null;
  /** Copilot: `dragLink(dragEvent, linktext)` builds the draggable for an internal link (plugins: call site only) [PS §4.5]. */
  dragLink(evt: DragEvent, linktext: string): Draggable;
  /** Copilot: `onDragStart(dragEvent, draggable)` starts the drag and shows the ghost (plugins: call site only) [PS §4.5]. */
  onDragStart(evt: DragEvent, draggable: Draggable): void;
}

/** `new DragManager(app)`. Stores `app` only. */
export type DragManagerConstructor = new (app: AppInternal) => DragManager;

/** `app.mobileNavbar`: Kanban reads `containerEl.clientHeight` [PS §4.5, DC §9]. */
export interface MobileNavbar {
  /** `div.mobile-navbar.mod-raised`, child of `.app-container` after `.status-bar`; `display: none` on the tablet profile [DC §9]. */
  containerEl: HTMLElement;
}

/** `app.mobileTabSwitcher`: an object on the mobile profile; no member is observed [PL §6.9, DC §9]. */
export interface MobileTabSwitcher {
  /** `div.mobile-tab-switcher`, child of `body` while open (phone). Our name; nothing reads it [DC §9]. */
  containerEl?: HTMLElement;
}

/** `app.mobileQuickActions`: an object on the mobile profile; no member is observed [PL §6.9]. */
export interface MobileQuickActions {
  /** Our name; nothing reads it [PL §6.9]. */
  containerEl?: HTMLElement;
}

/** `new MobileNavbar(app)`: creates its element under `app.dom.appContainerEl`. */
export type MobileNavbarConstructor = new (app: AppInternal) => MobileNavbar;
export type MobileTabSwitcherConstructor = new (app: AppInternal) => MobileTabSwitcher;
export type MobileQuickActionsConstructor = new (app: AppInternal) => MobileQuickActions;

/**
 * workspace/'s built-in registrar (see `BuiltinRegistrar` in ../internal): view types `empty`, `image`,
 * `audio`, `video`, `pdf` with their extensions [PL §6.7], the `workspace:*` commands, and the
 * protocol actions `open` and `new` [VF §5.7].
 */
export type WorkspaceBuiltins = (app: AppInternal) => void;
