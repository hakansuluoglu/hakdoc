// Seams owned by editor/: the concrete editor, the edit component chain, MarkdownView internals, the
// markdown embed, the editor-suggest manager, fold persistence and the mobile toolbar.
// Types only. Spec references: ED = design/compat/editor.md, PL = plugin-loader.md,
// PS = plugin-surface.md, DC = dom-and-css.md, VF = vault-format.md.
// "LOAD PATH" marks a member that an acceptance plugin reaches before its `onload` has settled.
import type { Extension } from '@codemirror/state';
import type { EditorView, ViewUpdate } from '@codemirror/view';
import type * as O from 'obsidian';
import type { AppInternal, ComponentInternal } from '../internal';
import type { PopoverSuggestInternal } from '../ui/internal';
import type { ItemViewHeader } from '../workspace/internal';

// ---------------------------------------------------------------------------------------------
// Folding
// ---------------------------------------------------------------------------------------------

/** Fold state of one file: 0-based line ranges plus the line count it was taken at; applied only if `lines` still matches [ED §4.5]. */
export interface FoldInfo {
  /** 0-based start and end lines of each fold [ED §4.5]. */
  folds: Array<{ from: number; to: number }>;
  /** Document line count when the info was taken [ED §4.5]. */
  lines: number;
}

/** `app.foldManager`: per-file fold persistence in localStorage under `<appId>-note-fold-<path>` [PL §6.9, ED §4.5]. Calendar and Kanban call `load` and `save`. */
export interface FoldManager {
  /** Stored info or `null`; synchronous [ED §4.5]. */
  load(file: O.TFile): FoldInfo | null;
  /** An info without folds (or `null`) removes the entry [ED §4.5]. */
  save(file: O.TFile, foldInfo: FoldInfo | null): void;
  /** `load` by path [ED §4.5]. */
  loadPath(path: string): FoldInfo | null;
  /** `save` by path [ED §4.5]. */
  savePath(path: string, foldInfo: FoldInfo | null): void;
}

/** `new FoldManager(app)`. Uses `app.loadLocalStorage` / `saveLocalStorage` lazily. */
export type FoldManagerConstructor = new (app: AppInternal) => FoldManager;

// ---------------------------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------------------------

/** A range passed to the highlight helpers. */
export interface EditorHighlightRange {
  /** Start, inclusive [ED §2.7]. */
  from: O.EditorPosition;
  /** End; empty or inverted ranges are skipped [ED §2.7]. */
  to: O.EditorPosition;
}

/**
 * Members of the concrete CodeMirror-backed `Editor` that plugins reach for; implement all of these
 * [ED §2.7]. `cm` is read by Dataview, Tasks, Copilot and Templater [PS §5].
 */
export interface EditorInternal extends O.Editor {
  /** The CodeMirror 6 view. Templater additionally probes `cm.cm` (the Vim adapter) inside a try block [PS §5]. */
  cm: EditorView;
  /** The edit component that owns this editor [ED §2.7]. */
  editorComponent: MarkdownEditorComponent;
  /** `cm.dom`, the `.cm-editor` element: not the component's `.markdown-source-view` wrapper, which is `editorComponent.editorEl` [ED §2, §2.7]. */
  containerEl: HTMLElement;
  /** The view that currently has focus: `cm`, or a nested table-cell editor's view [ED §2.7]. */
  readonly activeCM: EditorView;
  /** Called by the component once with itself; observed by name and arity only [ED §2.7]. */
  init(component: MarkdownEditorComponent): void;
  /** Screen rectangle of a position, or `null` when not rendered [ED §2.7]. */
  coordsAtPos(pos: O.EditorPosition, relativeToScroller?: boolean): { top: number; left: number; bottom: number; right: number } | null;
  /** Position under a screen point [ED §2.7]. */
  posAtCoords(x: number, y: number): O.EditorPosition | null;
  /** Position under a mouse event [ED §2.7]. */
  posAtMouse(evt: MouseEvent): O.EditorPosition | null;
  /** Mark decorations with `cssClass`; `replaceSameClass` first removes that class's highlights, `unfold` opens overlapping folds [ED §2.7]. */
  addHighlights(ranges: EditorHighlightRange[], cssClass: string, replaceSameClass?: boolean, unfold?: boolean): void;
  /** Without argument removes every class [ED §2.7]. */
  removeHighlights(cssClass?: string): void;
  /** Whether a highlight of that class (or any) exists [ED §2.7]. */
  hasHighlight(cssClass?: string): boolean;
  /** Appends at the document end and moves the caret there [ED §2.7]. */
  insertText(text: string): void;
}

/**
 * The rest of the observed prototype, to be added on demand [ED §2.7]. Names and arities are as
 * observed; return types were not, hence `unknown`.
 */
export interface EditorInternalOnDemand {
  /** Observed folding member; add on demand [ED §2.7]. */
  getAllFoldableLines(): unknown;
  /** Observed folding member; add on demand [ED §2.7]. */
  getFoldOffsets(): unknown;
  /** Observed folding member; add on demand [ED §2.7]. */
  foldLess(): void;
  /** Observed folding member; add on demand [ED §2.7]. */
  foldMore(): void;
  /** Observed text helper member; add on demand [ED §2.7]. */
  searchCursor(query: unknown): unknown;
  /** Observed text helper member; add on demand [ED §2.7]. */
  getClickableTokenAt(pos: O.EditorPosition): unknown;
  /** Observed text helper member; add on demand [ED §2.7]. */
  expandText(): void;
  /** Observed text helper member; add on demand [ED §2.7]. */
  setHeading(level: number): void;
  /** Observed text helper member; add on demand [ED §2.7]. */
  getSelectionHeadingLevel(): number;
  /** Observed text helper member; add on demand [ED §2.7]. */
  iterateSelectedLines(...args: unknown[]): unknown;
  /** Observed text helper member; add on demand [ED §2.7]. */
  everyLine(...args: unknown[]): unknown;
  /** Observed formatting member; add on demand [ED §2.7]. */
  toggleMarkdownFormatting(kind: string): void;
  /** Observed formatting member; add on demand [ED §2.7]. */
  clearMarkdownFormatting(): void;
  /** Observed formatting member; add on demand [ED §2.7]. */
  toggleHighlight(color?: string): void;
  /** Observed formatting member; add on demand [ED §2.7]. */
  toggleComment(): void;
  /** Observed formatting member; add on demand [ED §2.7]. */
  toggleBlockquote(): void;
  /** Observed formatting member; add on demand [ED §2.7]. */
  toggleBulletList(): void;
  /** Observed formatting member; add on demand [ED §2.7]. */
  toggleNumberList(): void;
  /** Observed formatting member; add on demand [ED §2.7]. */
  toggleCheckList(cycle?: boolean): void;
  /** Observed formatting member; add on demand [ED §2.7]. */
  isSelectionBlockquote(): boolean;
  /** Observed formatting member; add on demand [ED §2.7]. */
  isSelectionBulletList(): boolean;
  /** Observed formatting member; add on demand [ED §2.7]. */
  isSelectionNumberList(): boolean;
  /** Observed formatting member; add on demand [ED §2.7]. */
  isSelectionCheckedTask(): boolean;
  /** Observed formatting member; add on demand [ED §2.7]. */
  isSelectionHighlighted(): boolean;
  /** Observed formatting member; add on demand [ED §2.7]. */
  getFormattingRanges(): unknown;
  /** Observed formatting member; add on demand [ED §2.7]. */
  getHighlightSelectionRanges(): unknown;
  /** Observed insertion member; add on demand [ED §2.7]. */
  insertBlock(open: string, close: string): void;
  /** Observed insertion member; add on demand [ED §2.7]. */
  insertCodeblock(): void;
  /** Observed insertion member; add on demand [ED §2.7]. */
  insertMathBlock(): void;
  /** Observed insertion member; add on demand [ED §2.7]. */
  insertCallout(): void;
  /** Observed insertion member; add on demand [ED §2.7]. */
  insertHorizontalRule(): void;
  /** Observed insertion member; add on demand [ED §2.7]. */
  insertMarkdownLink(): void;
  /** Observed insertion member; add on demand [ED §2.7]. */
  insertFootnote(): void;
  /** Observed insertion member; add on demand [ED §2.7]. */
  insertTable(): void;
  /** Observed insertion member; add on demand [ED §2.7]. */
  triggerWikilink(embed: boolean): void;
  /** Observed list and newline member; add on demand [ED §2.7]. */
  indentList(): void;
  /** Observed list and newline member; add on demand [ED §2.7]. */
  unindentList(): void;
  /** Observed list and newline member; add on demand [ED §2.7]. */
  newlineAndIndentContinueMarkdownList(): void;
  /** Observed list and newline member; add on demand [ED §2.7]. */
  newlineAndIndentOnly(): void;
  /** Observed list and newline member; add on demand [ED §2.7]. */
  newlineOnly(): void;
  /** Observed table member; add on demand [ED §2.7]. */
  readonly inTableCell: boolean;
  /** Observed table member; add on demand [ED §2.7]. */
  getTableSelection(): unknown;
}

/** Statics of the concrete editor class beyond the typings [ED §2.7]. */
export interface EditorStatics {
  /** The `exec` map, command name → CodeMirror command; which command each name runs is the table of ED §2.4. Observed by name only [ED §2.7]. */
  commands: Record<O.EditorCommandName, (view: EditorView) => unknown>;
}

// ---------------------------------------------------------------------------------------------
// Edit component (the three-level chain) and its owner
// ---------------------------------------------------------------------------------------------

/**
 * Whatever owns an editor: a `MarkdownView`, a markdown embed, or a plugin's plain object. Kanban
 * passes `{app, showSearch, toggleMode, onMarkdownScroll, getMode, scroll, editMode, get editor(),
 * get file(), get path()}` — no `leaf`, no `save`, no `hoverPopover` [ED §3.6]. The edit component may
 * require nothing beyond the non-optional members here.
 */
export interface MarkdownEditorOwner {
  /** May be a `Proxy` of the app whose `vault.config` differs (Kanban) [ED §3.6]. */
  app: O.App;
  /** `null` for editors without a file; `EditorSuggest.onTrigger` then gets `null` [ED §4.3]. */
  readonly file: O.TFile | null;
  /** The editor this owner exposes; set as `workspace.activeEditor.editor` [ED §3.3]. */
  readonly editor?: O.Editor;
  /** Absent on Kanban's owner object [ED §3.6]. */
  hoverPopover?: O.HoverPopover | null;
  /** Called on whatever `workspace.activeEditor` is when an editor command resolves its target; every host-made owner must have it [ED §3.3]. */
  getMode(): O.MarkdownViewModeType;
  /** Optional: opens the in-file search [ED §3.6]. */
  showSearch?(replace?: boolean): void;
  /** Optional: source ↔ preview [ED §3.6]. */
  toggleMode?(): void;
  /** Called by the component when its editor scrolls; a `MarkdownView` answers by triggering `markdown-scroll` [ED §3.6]. */
  onMarkdownScroll?(): void;
  /** Kanban sets `0` [ED §3.6]. */
  scroll?: number;
  /** Kanban stores the component it created here [ED §3.6]. */
  editMode?: MarkdownEditorComponent | null;
  /** Path of `file`, or `""` [ED §3.6]. */
  readonly path?: string;
}

/**
 * The interface both modes of a `MarkdownView` share (`view.modes.source`, `view.modes.preview`):
 * the public `MarkdownSubView` plus what `MarkdownView` calls when switching and syncing [ED §3.1-3.2].
 * The edit component has all of these on the observed prototype; for the reading view only `type`,
 * the four `MarkdownSubView` methods and `clear`/`rerender` are stated, the rest is required here by
 * symmetry so the view can treat both modes alike.
 */
export interface MarkdownViewMode extends O.MarkdownSubView {
  /** `view.getMode()` returns it [ED §3.1]. */
  type: O.MarkdownViewModeType;
  /**
   * Reading view: its root `.markdown-reading-view`, created under `view.contentEl`. Edit component:
   * the element its constructor was given (`view.contentEl` for a `MarkdownView`, the embed's
   * `editorEl`, Kanban's own div); its root is `editorEl` (`.markdown-source-view`), a child of this
   * element [ED §3.2, §3.6, DC §5].
   */
  containerEl: HTMLElement;
  /** Empties the mode [ED §3.1]. */
  clear(): void;
  /** Makes the mode's root (`.markdown-source-view` / `.markdown-reading-view`) visible; the other mode's root gets inline `display: none` [ED §3.1, DC §5]. */
  show(): void;
  /** Hides the mode; the edit mode saves first [ED §3.1]. */
  hide(): void;
  /** Taken from the old mode on a switch [ED §3.1, §4.5]. */
  getFoldInfo(): FoldInfo | null;
  /** Given to the new mode on a switch [ED §3.1, §4.5]. */
  applyFoldInfo(info: FoldInfo): void;
  /** Adds this mode's keys (`cursor`, `scroll`, …) to the object and returns it [ED §3.5]. */
  getEphemeralState(state: Record<string, unknown>): Record<string, unknown>;
  /** Applies `cursor`, `focus`, `scroll`, `line`, … [ED §3.5]. */
  setEphemeralState(state: Record<string, unknown>): void;
  /** Re-reads settings; called by `MarkdownView.updateOptions()` for every mode [ED §3.1]. */
  updateOptions(): void;
  /** `view.showSearch(replace)` forwards to the current mode [ED §3.1]. */
  showSearch(replace?: boolean): void;
}

/**
 * The markdown-level edit component: `view.editMode`, `editor.editorComponent`, and the class Kanban
 * extracts and subclasses [ED §3.2, §3.6]. It serves Source mode and Live Preview alike.
 */
export interface MarkdownEditorComponent extends ComponentInternal, MarkdownViewMode {
  /** Always `"source"`, also in Live Preview [ED §3.1]. */
  type: 'source';
  /** The `app` passed to the constructor, possibly a proxy [ED §3.6]. */
  app: O.App;
  /** Third constructor argument [ED §3.6]. */
  owner: MarkdownEditorOwner;
  /** Same object as `owner` when the owner is a `MarkdownView` [ED §3.2]. */
  view: MarkdownEditorOwner;
  /** `.markdown-source-view.cm-s-obsidian.mod-cm6` [DC §5, ED §6]. */
  editorEl: HTMLElement;
  /** `.cm-sizer` [ED §3.2]. */
  sizerEl: HTMLElement;
  /** Kanban reads it right after `set(text)` [ED §3.6]. */
  cm: EditorView;
  /** The `Editor` over `cm` [ED §3.2]. */
  editor: EditorInternal;
  /** The workspace-wide manager (`app.workspace.editorSuggest`) [ED §3.2]. */
  editorSuggest: EditorSuggestManager;
  /** `true` when Live Preview is off [ED §3.2]. */
  sourceMode: boolean;
  /** Cache of `buildLocalExtensions()`; cleared by `destroy()` [ED §3.2]. */
  localExtensions: Extension[] | null;
  /** Observed by name only [ED §3.2]. */
  clipboardManager: unknown;
  /** Observed by name only [ED §3.2]. */
  search: unknown;
  /** Observed by name only [ED §3.2]. */
  cmInit: unknown;
  /** Observed by name only [ED §3.2]. */
  tableCell: unknown;
  /** Observed by name only [ED §3.2]. */
  cursorPopupEl: HTMLElement | null;
  /** Observed by name only; what `setCssClass` stored [ED §3.2]. */
  cssClasses: string[];
  /** Observed by name only [ED §3.2]. */
  parseFrontmatter: boolean;
  /** Observed by name only [ED §3.2]. */
  isScrolling: boolean;
  /** Observed by name only [ED §3.2]. */
  scrollerHeight: number;
  /** Observed by name only [ED §3.2]. */
  cleanupFns: Array<() => unknown>;
  /** Observed by name only [ED §3.2]. */
  livePreviewPlugin: unknown;
  /** Observed by name only [ED §3.2]. */
  propertiesExtension: unknown;
  /** Observed by name only [ED §3.2]. */
  requestOnInternalDataChange: O.Debouncer<[], void>;
  /** Debounced 500 ms fold save [ED §3.2, §4.5]. */
  requestSaveFolds: O.Debouncer<[], void>;

  /** `owner.file` [ED §3.2]. */
  readonly file: O.TFile | null;
  /** Path of `file`, or `""` [ED §3.2]. */
  readonly path: string;
  /** Same as `editor.activeCM` [ED §3.2]. */
  readonly activeCM: EditorView;

  /** Live editor text [ED §3.2]. */
  get(): string;
  /** The first call always builds a fresh `EditorState`, whatever `clear` is; Kanban calls it with one argument [ED §3.6, §4.2]. */
  set(data: string, clear?: boolean): void;
  /** Focuses `cm` [ED §3.2]. */
  focus(): void;
  /** Selected text [ED §3.2]. */
  getSelection(): string;
  /** Built once per editor and cached; subclasses override it, call `super` and push their own (Kanban) [ED §3.6, §4.2]. */
  buildLocalExtensions(): Extension[];
  /** Cached `buildLocalExtensions()` [ED §3.2, §4.2]. */
  getLocalExtensions(): Extension[];
  /** Rebuilt on every `updateOptions()`; ends with a spread of `app.workspace.editorExtensions` before the subclass additions [ED §4.2]. */
  getDynamicExtensions(): Extension[];
  /** One dispatch: compartment reconfigure plus the `editorLivePreviewField` effect; nothing before the first `set`/`clear` [ED §3.2]. */
  updateOptions(): void;
  /** Flips `sourceMode`, then `updateOptions()` [ED §3.2]. */
  toggleSource(): void;
  /** Applies the note's `cssclasses` [ED §3.2]. */
  setCssClass(classes: string[]): void;
  /** Update listener; the markdown level fires `editor-change` / `editor-selection-change` from here. Overridable [ED §3.4, §3.6]. */
  onUpdate(update: ViewUpdate, changed: boolean): void;
  /** Hook called after the `editor-menu` event; subclasses append items [ED §3.4]. */
  onMenu(menu: O.Menu): void;
  /** Reacts to vault `config-changed` [ED §3.2]. */
  onConfigChanged(key: string): void;
  /** An empty list clears `is-flashing`; otherwise flashes, moves the cursor to the first range and centres it [ED §3.2]. */
  highlightSearchMatches(ranges: EditorHighlightRange[], scroll?: boolean, moveCursor?: boolean, replaceSameClass?: boolean): void;
  /** Keeps undo history per path [ED §3.2, §4.2]. */
  saveHistory(): void;
  /** Observed by name only [ED §3.2]. */
  resetSyntaxHighlighting(): void;
  /** Destroys `cm`, clears the local-extension cache [ED §3.2]. */
  destroy(): void;
  /** Observed by name only [ED §3.2]. */
  reinit(): void;
  /** Moves the editor under another element [ED §3.2]. */
  reparent(containerEl: HTMLElement): void;
  /** Observed by name only [ED §3.2]. */
  tryCollapseListMarker(view: EditorView, text: string): unknown;
  /** Observed by name only [ED §3.2]. */
  tryPasteUrl(view: EditorView, text: string): unknown;
}

/**
 * Constructor of the base and markdown levels: exactly `(app, containerEl, owner)` [ED §3.6].
 * The class must read settings through `app.vault.getConfig` on the `app` it was given.
 * LOAD PATH (Kanban's `onload` extracts the markdown-level class and throws if a step is missing).
 */
export type MarkdownEditorConstructor = new (
  app: O.App,
  containerEl: HTMLElement,
  owner: MarkdownEditorOwner,
) => MarkdownEditorComponent;

// ---------------------------------------------------------------------------------------------
// MarkdownView
// ---------------------------------------------------------------------------------------------

/** State object of a Markdown view [ED §3.1, VF §1.6]. */
export interface MarkdownViewState {
  /** Vault path [VF §1.6]. */
  file?: string;
  /** `getMode()` at save time [ED §3.1]. */
  mode: O.MarkdownViewModeType;
  /** `true` = plain Source mode, `false` = Live Preview [ED §3.1]. */
  source: boolean;
  /** In-document backlinks shown [VF §1.6]. */
  backlinks?: boolean;
  /** Observed by name only [ED §3.1]. */
  backlinkOpts?: unknown;
}

/**
 * `MarkdownView` beyond the typings [ED §3.1]. The public `editor` must be a prototype getter returning
 * `editMode.editor`, in every mode. A `MarkdownView` is also a valid {@link MarkdownEditorOwner}. The
 * header elements (`headerEl`, `titleEl`, `actionsEl`, …) come from workspace/'s `ItemView`.
 */
export interface MarkdownViewInternal extends O.MarkdownView, ItemViewHeader {
  /** Own property [ED §3.1]. */
  app: O.App;
  /** Narrowed: the concrete editor [ED §3.1]. */
  editor: EditorInternal;
  /** Own property [ED §3.1]. */
  hoverPopover: O.HoverPopover | null;
  /** Both modes; both subtrees are always in `.view-content` [ED §3.1, DC §5]. */
  modes: { source: MarkdownEditorComponent; preview: O.MarkdownPreviewView & MarkdownViewMode };
  /** The edit component, `type === 'source'`; serves Source mode and Live Preview. Its class is `MarkdownEditView` in the typings [ED §3.1]. */
  editMode: MarkdownEditorComponent;
  /** Narrowed: the reading view also satisfies the shared mode interface [ED §3.1]. */
  previewMode: O.MarkdownPreviewView & MarkdownViewMode;
  /** Legacy shim: a plain object, not the edit component [ED §3.1]. */
  sourceMode: { cmEditor: O.Editor };
  /** Last text synced out of the editor [ED §3.1]. */
  data: string;
  /** The properties editor inside `.metadata-container`; observed by name only [ED §3.1]. */
  metadataEditor: unknown;
  /** `.inline-title` [ED §3.1, DC §5]. */
  inlineTitleEl: HTMLElement;
  /** `.embedded-backlinks` [ED §3.1, DC §5]. */
  backlinksEl: HTMLElement;
  /** Observed by name only [ED §3.1]. */
  showBacklinks: boolean;
  /** Observed by name only [ED §3.1]. */
  rawFrontmatter: unknown;
  /** The reading/editing toggle among the view actions [DC §3.4]. Observed by name only [ED §3.1]. */
  modeButtonEl: HTMLElement;
  /** Observed by name only: unsaved changes exist [ED §3.1]. */
  dirty: boolean;
  /** Observed by name only: the text of the last save [ED §3.1]. */
  lastSavedData: unknown;
  /** Observed by name only: the save in flight [ED §3.1]. */
  savePromise: unknown;
  /** Observed by name only [ED §3.1]. */
  isPlaintext: boolean;
  /** Observed by name only [ED §3.1]. */
  fileBeingRenamed: unknown;
  /** Observed by name only [ED §3.1]. */
  initialScope: unknown;
  /** Observed by name only [ED §3.1]. */
  canDropAnywhere: boolean;
  /** Last recorded scroll position [ED §3.1, §3.5]. */
  scroll: number;
  /** `{ file, mode, source, backlinks }` [ED §3.1]. */
  getState(): MarkdownViewState & Record<string, unknown>;
  /** Calls `updateOptions()` on every entry of `modes`; `workspace.updateOptions()` calls this on every Markdown leaf [ED §3.1, §4.2]. */
  updateOptions(): void;
  /** Flips `state.mode` through `leaf.setViewState` [ED §3.1]. */
  toggleMode(): void;
  /** Forwards to `editMode.editor` [ED §3.1]. */
  undo(): void;
  /** Forwards to `editMode.editor` [ED §3.1]. */
  redo(): void;
  /** `false` in plain Source mode, else `propertiesInDocument === "visible"` [ED §3.1]. */
  canShowProperties(): boolean;
  /** Syncs `data` out of the editor and requests a save [ED §3.1]. */
  onInternalDataChange(): void;
  /** Triggers workspace `markdown-scroll` with this view [ED §3.4]. */
  onMarkdownScroll(): void;
}

/** Statics of the `MarkdownView` class beyond the typings [ED §3.1]. */
export interface MarkdownViewStatics {
  /** Undocumented static [ED §3.1]. */
  VIEW_TYPE: 'markdown';
}

// ---------------------------------------------------------------------------------------------
// Markdown embed (the `md` embed creator)
// ---------------------------------------------------------------------------------------------

/**
 * Object returned by `app.embedRegistry.embedByExtension.md(ctx, file, subpath)` unless
 * `ctx.displayMode` is truthy [ED §3.6]. editor/ registers this creator (see `EditorBuiltins`): the
 * object's `editMode` must be an instance of a class whose parent is the markdown-level class, i.e.
 * `Object.getPrototypeOf(Object.getPrototypeOf(embed.editMode)).constructor` is a
 * {@link MarkdownEditorConstructor}. The preview side is rendered with the public
 * `MarkdownRenderer.render`. LOAD PATH (Kanban: `load()`, `editable = true`, `showEditor()`, read
 * `editMode`, `unload()`).
 */
export interface MarkdownEmbed extends ComponentInternal, MarkdownEditorOwner {
  /** `ctx.app` [ED §3.6]. */
  app: O.App;
  /** `ctx.containerEl`; gets `.markdown-embed` [ED §3.6, DC §7.8]. */
  containerEl: HTMLElement;
  /** Second creator argument; Kanban passes `null` [ED §3.6]. */
  file: O.TFile | null;
  /** `ctx.state`; `mode: "source"` starts in the editor [ED §3.6]. */
  state: Record<string, unknown>;
  /** Own property [ED §3.6]. */
  hoverPopover: O.HoverPopover | null;
  /** Default `false`; `showEditor` is a no-op unless it is `true` [ED §3.6]. LOAD PATH (Kanban sets it). */
  editable: boolean;
  /** Current text of the embedded note [ED §3.6]. */
  text: string;
  /** Both are `div.markdown-embed-content` [DC §7.8]. */
  previewEl: HTMLElement;
  /** Passed to the edit class as its container [ED §3.6]. */
  editorEl: HTMLElement;
  /** The display side; shape not observed [ED §3.6]. */
  previewMode: unknown;
  /** `null` until `showEditor` [ED §3.6]. LOAD PATH (Kanban takes the class two prototype steps up from it). */
  editMode: MarkdownEditorComponent | null;
  /** `editMode?.editor` [ED §3.6]. */
  readonly editor: O.Editor | undefined;
  /** Path of `file`, or `""` [ED §3.6]. */
  readonly path: string;
  /** Observed by name only [ED §3.6]. */
  readonly scroll: number;
  /** Creates `editMode` if absent and calls `editMode.set(text, true)` [ED §3.6]. LOAD PATH (Kanban). */
  showEditor(coords?: unknown): void;
  /** Back to the display side, optionally saving first [ED §3.6]. */
  showPreview(save?: boolean): void;
  /** Destroys `editMode`, optionally saving first [ED §3.6]. */
  destroyEditor(save?: boolean): void;
  /** Replaces `text` in both sides [ED §3.6]. */
  set(text: string, clear: boolean): void;
  /** Writes `text` to the file [ED §3.6]. */
  save(text: string, saved?: boolean): void;
  /** `'source'` while its editor exists, `'preview'` otherwise [ED §3.3]. */
  getMode(): O.MarkdownViewModeType;
  /** Editor ↔ preview [ED §3.6]. */
  toggleMode(): void;
  /** Opens the search of the current side [ED §3.6]. */
  showSearch(replace?: boolean): void;
}

// ---------------------------------------------------------------------------------------------
// Editor suggest
// ---------------------------------------------------------------------------------------------

/** `EditorSuggest` beyond the typings [ED §4.3, PS §4.3]. */
export interface EditorSuggestInternal<T> extends O.EditorSuggest<T>, PopoverSuggestInternal<T> {
  /** Called by the manager; sets `context`, asks `getSuggestions` when `typed` or already open, returns truthy when it claimed the position [ED §4.3]. */
  trigger(editor: O.Editor, file: O.TFile | null, typed: boolean): boolean | undefined;
  /** Empty list closes; otherwise truncates to `limit`, fills the chooser and positions the popup under `context.start`..`context.end` [ED §4.3]. */
  showSuggestions(suggestions: T[]): void;
  /** Kanban calls `this.updatePosition(true)` on its `EditorSuggest` subclass to re-place the popup (name and call form only) [PS §4.3]. */
  updatePosition(force?: boolean): void;
}

/** `app.workspace.editorSuggest` [PL §5.3, §6.11, ED §4.3]. */
export interface EditorSuggestManager {
  /** Tried in order, first truthy `trigger` wins. Four built-in suggests are added by the constructor; plugin ones follow. Kanban searches this array [PS §4.5]. */
  suggests: Array<O.EditorSuggest<any>>;
  /** The open suggest, or `null` [PL §6.11, ED §4.3]. */
  currentSuggest: O.EditorSuggest<any> | null;
  /** Appends [PL §5.3]. LOAD PATH (`Plugin.registerEditorSuggest`: Tasks, Kanban). */
  addSuggest(suggest: O.EditorSuggest<any>): void;
  /** Closes it first if it is the open one, then removes it [ED §4.3]. */
  removeSuggest(suggest: O.EditorSuggest<any>): void;
  /** Called by each editor's update listener, 50 ms debounced; does nothing unless `editor.cm.hasFocus` [ED §4.3]. */
  trigger(editor: O.Editor, file: O.TFile | null, typed: boolean): void;
}

/** `new EditorSuggestManager(app)`. Stores `app`; adds the four built-in suggests. */
export type EditorSuggestManagerConstructor = new (app: AppInternal) => EditorSuggestManager;

// ---------------------------------------------------------------------------------------------
// Mobile toolbar
// ---------------------------------------------------------------------------------------------

/** `app.mobileToolbar`: an object on our (mobile) profile [PL §6.9, PS §2]. */
export interface MobileToolbar {
  /** Kanban calls it on focus and blur of a card editor when `Platform.isMobile`; re-evaluates visibility and buttons [ED §3.6]. */
  update(): void;
  /** `div.mobile-toolbar`, child of `.app-container`, present while an editor has focus; `body` then has `mod-toolbar-open` [DC §9]. Our name; nothing reads it. */
  containerEl?: HTMLElement;
}

/** `new MobileToolbar(app)`. Reads `app.dom`, `app.commands` and `app.workspace` lazily. */
export type MobileToolbarConstructor = new (app: AppInternal) => MobileToolbar;

/**
 * editor/'s built-in registrar (see `BuiltinRegistrar` in ../internal): view type `markdown` with
 * extension `md` [PL §6.7], the `md` embed creator on `app.embedRegistry` [ED §3.6], and the
 * `editor:*` commands [ED §9].
 */
export type EditorBuiltins = (app: AppInternal) => void;
