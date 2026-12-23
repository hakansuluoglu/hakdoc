// Level 1 of the edit component chain (design/compat/editor.md §3.6): a generic CodeMirror host
// with the constructor `(app, containerEl, owner)`. It owns the `EditorView`, the `Editor`, the
// extension assembly `[local, Compartment(dynamic), base]`, `set`/`get`/`clear`, clipboard and
// context-menu plumbing. The markdown level (./markdown-editor) adds the language and the
// workspace events.
import '../cm-modules';
import { historyField } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { openSearchPanel, search } from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, Prec, type Extension, type StateEffect, type StateField, type Text } from '@codemirror/state';
import { EditorView, keymap, type ViewUpdate } from '@codemirror/view';
import type * as O from 'obsidian';
import { Component } from '../../base/component';
import { Platform } from '../../base/platform';
import { debounce } from '../../base/util';
import { anyPhase } from '../../internal';
import { CMEditor } from '../cm-editor';
import { getEditorConfig, type EditorConfig } from '../config';
import { baseExtensions } from '../extensions/base';
import { bracketClosing, smartIndentList } from '../extensions/misc';
import type { EditorHighlightRange, EditorSuggestManager, FoldInfo, MarkdownEditorOwner } from '../internal';
import { livePreview } from '../live-preview';
import { frontmatterBodyStart, frontmatterGuard } from '../live-preview/frontmatter-guard';
import { editorLivePreviewField, hostFieldInit, setLivePreview } from '../state-fields';
import { ClipboardManager } from './clipboard';
import { showEditorMenu } from './context-menu';
import { linkInteractions } from './link-clicks';

/** Undo histories of the most recently edited files, by path (design/compat/editor.md §4.2). */
const savedHistories = new Map<string, { doc: Text; history: unknown }>();
const MAX_SAVED_HISTORIES = 20;

/** Structural rules the wrapped content needs to lay out at all; everything visual is the stylesheet's. */
const structureTheme = EditorView.baseTheme({
  '&': { height: '100%' },
  '.cm-scroller': { overflowY: 'auto' },
  '.cm-sizer': { flex: '1 1 0%', minWidth: '0', maxWidth: '100%' },
  '.cm-contentContainer': { display: 'flex', minWidth: '0' },
  '.cm-contentContainer > .cm-content': { flexBasis: '0%' },
  // iOS zooms the page when a focused editable has a computed font size below 16px.
  '&.mod-min-font-16 .cm-content': { fontSize: 'max(16px, 1em)' },
});

function hasFinePointer(): boolean {
  try {
    return activeWindow.matchMedia('(hover: hover) and (pointer: fine)').matches;
  } catch {
    return false;
  }
}

/** Keys that reconfigure the base level when they change. */
const BASE_CONFIG_KEYS = new Set(['useTab', 'tabSize', 'rightToLeft', 'spellcheck', 'autoPairBrackets', 'autoPairMarkdown', 'smartIndentList', 'vimMode']);

/**
 * Moves `.cm-content` into `.cm-sizer > .cm-contentContainer` (design/compat/editor.md §6.1) and
 * makes later gutter insertions land next to it.
 */
function mountSizer(cm: EditorView): HTMLElement {
  const scroller = cm.scrollDOM, content = cm.contentDOM;
  const doc = scroller.ownerDocument;
  const sizer = doc.createElement('div');
  sizer.className = 'cm-sizer';
  const container = doc.createElement('div');
  container.className = 'cm-contentContainer';
  scroller.insertBefore(sizer, content);
  sizer.appendChild(container);
  container.appendChild(content);
  // CodeMirror inserts its gutters with `scrollDOM.insertBefore(gutters, contentDOM)`; the content
  // is no longer a child of the scroller, so route that call to the content's real parent.
  const insertBefore = scroller.insertBefore;
  scroller.insertBefore = function <T extends Node>(this: HTMLElement, node: T, ref: Node | null): T {
    if (ref && ref.parentNode && ref.parentNode !== this) return ref.parentNode.insertBefore(node, ref);
    return insertBefore.call(this, node, ref) as T;
  };
  return sizer;
}

export class BaseEditor extends Component {
  app: O.App;
  owner: MarkdownEditorOwner;
  view: MarkdownEditorOwner;
  containerEl: HTMLElement;
  editorEl: HTMLElement;
  sizerEl: HTMLElement;
  cm: EditorView;
  editor: CMEditor;
  editorSuggest: EditorSuggestManager;
  clipboardManager: ClipboardManager;
  search: unknown = null;
  type: 'source' = 'source';
  /** `true` when Live Preview is off. */
  sourceMode: boolean;
  /** Whether a real state exists, i.e. `set` or `clear` ran at least once. */
  cmInit = false;
  tableCell: unknown = null;
  cursorPopupEl: HTMLElement | null = null;
  cssClasses: string[] = [];
  parseFrontmatter = true;
  isScrolling = false;
  scrollerHeight = 0;
  cleanupFns: Array<() => unknown> = [];
  livePreviewPlugin: unknown = null;
  localExtensions: Extension[] | null = null;
  propertiesExtension: unknown = null;
  requestOnInternalDataChange: O.Debouncer<[], void>;
  requestSaveFolds: O.Debouncer<[], void>;

  /** Holds the dynamic extensions; reconfigured by `updateOptions()`. */
  protected optionsCompartment = new Compartment();
  /** Whether a user edit happened since the suggest manager was last asked. */
  protected typedSinceTrigger = false;
  protected requestSuggest: O.Debouncer<[], void>;
  protected destroyed = false;

  constructor(app: O.App, containerEl: HTMLElement, owner: MarkdownEditorOwner) {
    super();
    this.app = app;
    this.owner = owner;
    this.view = owner;
    this.containerEl = containerEl;
    this.editorEl = containerEl.createDiv({ cls: 'markdown-source-view cm-s-obsidian mod-cm6' });
    // The view exists before the first document does: `set` builds the real state, whose fields
    // need the view (editorEditorField).
    this.cm = new EditorView({ parent: this.editorEl, state: EditorState.create({ extensions: [structureTheme] }) });
    this.sizerEl = mountSizer(this.cm);
    this.editor = new CMEditor(this.cm, this as unknown as ConstructorParameters<typeof CMEditor>[1]);
    this.editorSuggest = anyPhase(app.workspace)?.editorSuggest as EditorSuggestManager;
    this.clipboardManager = new ClipboardManager(this);
    this.sourceMode = !getEditorConfig(app, 'livePreview');
    this.requestOnInternalDataChange = debounce(() => this.onInternalDataChange(), 0, false);
    this.requestSaveFolds = debounce(() => this.saveFolds(), 500, true);
    this.requestSuggest = debounce(() => this.triggerSuggest(), 50, true);

    const vault = app.vault as unknown as { on?(name: string, cb: (key: string) => void): O.EventRef; offref?(ref: O.EventRef): void };
    if (vault && typeof vault.on == 'function') {
      const ref = vault.on('config-changed', (key: string) => this.onConfigChanged(key));
      this.cleanupFns.push(() => vault.offref?.(ref));
    }
  }

  // --- Owner accessors --------------------------------------------------------------------------

  get file(): O.TFile | null {
    return this.owner.file ?? null;
  }

  get path(): string {
    return this.file?.path ?? '';
  }

  /** The view that has focus: `cm`, or a nested table-cell editor's. */
  get activeCM(): EditorView {
    return this.cm;
  }

  protected config<K extends keyof EditorConfig>(key: K): EditorConfig[K] {
    return getEditorConfig(this.app, key);
  }

  // --- Content ------------------------------------------------------------------------------------

  get(): string {
    return this.cm.state.doc.toString();
  }

  /**
   * `clear` (or the very first call): builds a fresh `EditorState` from the three extension groups,
   * restoring the saved undo history of this path when the length still matches. Otherwise applies
   * a minimal diff as one change with `userEvent: "set"`, so cursor and history survive.
   */
  set(data: string, clear?: boolean): void {
    if (this.destroyed) return;
    if (clear || !this.cmInit) {
      const extensions: Extension[] = [this.getLocalExtensions(), this.optionsCompartment.of(this.getDynamicExtensions()), baseExtensions, structureTheme];
      const saved = this.path ? savedHistories.get(this.path) : undefined;
      // Stricter than "same length": the history is only valid for the very text it was recorded
      // on; undoing against other text of equal length would corrupt the note.
      if (saved && saved.doc.length == data.length && saved.doc.toString() == data) {
        extensions.push((historyField as unknown as StateField<unknown>).init(() => saved.history));
      }
      this.cmInit = true;
      let state = EditorState.create({ doc: data, extensions });
      // With the frontmatter hidden behind the properties block, the caret starts in the body.
      if (!this.sourceMode && this.hidesFrontmatter()) {
        const start = frontmatterBodyStart(state.doc);
        if (start > 0) state = EditorState.create({ doc: state.doc, extensions, selection: { anchor: start } });
      }
      this.cm.setState(state);
      this.updateClasses();
      this.cm.scrollDOM.scrollTop = 0;
      this.onStateCreated();
      return;
    }
    const current = this.get();
    if (current == data) return;
    // Common prefix and suffix: everything in between is replaced.
    let start = 0;
    const max = Math.min(current.length, data.length);
    while (start < max && current.charCodeAt(start) == data.charCodeAt(start)) start++;
    let endA = current.length, endB = data.length;
    while (endA > start && endB > start && current.charCodeAt(endA - 1) == data.charCodeAt(endB - 1)) {
      endA--;
      endB--;
    }
    this.cm.dispatch({ changes: { from: start, to: endA, insert: data.slice(start, endB) }, userEvent: 'set' });
  }

  clear(): void {
    this.saveHistory();
    this.set('', true);
  }

  /** Hook: a new state was installed by `set(data, true)`. */
  protected onStateCreated(): void {}

  getSelection(): string {
    return this.editor.getSelection();
  }

  focus(): void {
    this.editor.focus();
  }

  // --- Extensions ---------------------------------------------------------------------------------

  /** Built once per editor and cached in `localExtensions`. */
  getLocalExtensions(): Extension[] {
    return (this.localExtensions ??= this.buildLocalExtensions());
  }

  buildLocalExtensions(): Extension[] {
    // `currentSuggest` stays set after its popup closed (no match); only an open popup owns the keys.
    const suggestOpen = (): boolean => !!(this.editorSuggest?.currentSuggest as unknown as { isOpen?: boolean } | null)?.isOpen;
    return [
      ...hostFieldInit(() => this.cm, this.owner as unknown as O.MarkdownFileInfo),
      EditorView.updateListener.of((update) => this.onUpdate(update, update.docChanged)),
      // While a suggestion popup is open its own scope handles these keys; the editor must not act
      // on them as well. Escape clears the highlights and stays unhandled.
      Prec.highest(
        keymap.of([
          { key: 'ArrowUp', run: suggestOpen },
          { key: 'ArrowDown', run: suggestOpen },
          { key: 'Enter', run: suggestOpen },
          { key: 'Tab', run: suggestOpen },
          {
            key: 'Escape',
            run: () => {
              this.editor.removeHighlights();
              return false;
            },
          },
        ]),
      ),
      linkInteractions(this),
      EditorView.domEventHandlers({
        dragover: (evt) => this.clipboardManager.handleDragOver(evt),
        drop: (evt) => this.clipboardManager.handleDrop(evt),
        paste: (evt) => this.clipboardManager.handlePaste(evt),
        focus: () => {
          this.onFocus();
          return false;
        },
        blur: () => {
          this.onBlur();
          return false;
        },
        contextmenu: (evt) => this.onContextMenu(evt),
      }),
    ];
  }

  /** Rebuilt on every `updateOptions()`; ends with the workspace's plugin extensions. */
  getDynamicExtensions(): Extension[] {
    const tabSize = Math.max(1, Number(this.config('tabSize')) || 4);
    const rtl = this.isRtl();
    const extensions: Extension[] = [
      EditorState.tabSize.of(tabSize),
      // Without tabs the unit is always four spaces, whatever the tab size is.
      indentUnit.of(this.config('useTab') ? '\t' : '    '),
      smartIndentList.of(!!this.config('smartIndentList')),
      EditorView.editorAttributes.of(rtl ? { dir: 'rtl' } : {}),
      EditorView.contentAttributes.of({
        spellcheck: this.config('spellcheck') ? 'true' : 'false',
        autocorrect: 'on',
        autocapitalize: 'on',
        contenteditable: 'true',
        writingsuggestions: 'false',
      }),
      (editorLivePreviewField as unknown as StateField<boolean>).init(() => !this.sourceMode),
    ];
    if (Platform.isPhone || activeDocument.body.classList.contains('is-ios')) {
      extensions.push(EditorView.editorAttributes.of({ class: 'mod-min-font-16' }));
    }
    if (!this.sourceMode) extensions.push(livePreview(this), frontmatterGuard(this));
    extensions.push(bracketClosing(!!this.config('autoPairBrackets'), !!this.config('autoPairMarkdown')));
    extensions.push(search({ top: true }));
    // Plugins register an array and mutate it in place, so the array is re-read on every rebuild.
    const workspace = anyPhase(this.app.workspace) as unknown as { editorExtensions?: Extension[] } | undefined;
    if (workspace?.editorExtensions) extensions.push(...workspace.editorExtensions);
    return extensions;
  }

  /** One dispatch: the compartment reconfigure plus the Live Preview field. Nothing before the first `set`/`clear`. */
  updateOptions(): void {
    if (!this.cmInit || this.destroyed) return;
    const effects: StateEffect<unknown>[] = [this.optionsCompartment.reconfigure(this.getDynamicExtensions()), setLivePreview(!this.sourceMode)];
    this.cm.dispatch({ effects });
    this.updateClasses();
    this.keepCaretOutOfFrontmatter();
  }

  /** After Live Preview was switched on: a caret left inside the now hidden frontmatter moves to the body. */
  protected keepCaretOutOfFrontmatter(): void {
    if (this.sourceMode || !this.hidesFrontmatter()) return;
    const start = frontmatterBodyStart(this.cm.state.doc);
    const { selection } = this.cm.state;
    if (start < 0 || selection.ranges.every((range) => range.from >= start)) return;
    this.cm.dispatch({
      selection: EditorSelection.create(
        selection.ranges.map((range) => EditorSelection.range(Math.max(range.anchor, start), Math.max(range.head, start))),
        selection.mainIndex,
      ),
    });
  }

  /** Flips Source mode / Live Preview. */
  toggleSource(): void {
    this.sourceMode = !this.sourceMode;
    this.updateOptions();
  }

  protected isRtl(): boolean {
    return !!this.config('rightToLeft') || activeDocument.body.classList.contains('mod-rtl');
  }

  /** State classes on `.markdown-source-view` (design/compat/editor.md §6.2). */
  protected updateClasses(): void {
    const rtl = this.isRtl();
    this.editorEl.toggleClass('is-live-preview', !this.sourceMode);
    this.editorEl.toggleClass('is-rtl', rtl);
    if (rtl) this.editorEl.setAttribute('dir', 'rtl');
    else this.editorEl.removeAttribute('dir');
  }

  onConfigChanged(key: string): void {
    if (BASE_CONFIG_KEYS.has(key)) this.updateOptions();
  }

  // --- Updates, focus, suggest ----------------------------------------------------------------------

  /** Update listener of the editor; overridable. `changed` is `update.docChanged`. */
  onUpdate(update: ViewUpdate, changed: boolean): void {
    if (changed) {
      for (const tr of update.transactions) {
        if (tr.docChanged && !tr.isUserEvent('set') && (tr.isUserEvent('input') || tr.isUserEvent('delete'))) this.typedSinceTrigger = true;
      }
    }
    if (update.focusChanged || changed || update.selectionSet) this.requestSuggest();
  }

  protected triggerSuggest(): void {
    if (this.destroyed) return;
    const typed = this.typedSinceTrigger;
    this.typedSinceTrigger = false;
    try {
      this.editorSuggest?.trigger(this.editor, this.file, typed);
    } catch (error) {
      console.error(error);
    }
  }

  protected onFocus(): void {
    const workspace = anyPhase(this.app.workspace) as unknown as { activeEditor: unknown } | undefined;
    if (workspace) {
      try {
        workspace.activeEditor = this.owner;
      } catch (error) {
        console.error(error);
      }
    }
    this.updateMobileToolbar();
  }

  protected onBlur(): void {
    this.closeSuggest();
    this.updateMobileToolbar();
  }

  /** Closes the suggestion popup of this workspace, if one is open. */
  protected closeSuggest(): void {
    try {
      (this.editorSuggest as unknown as { close?(): void } | undefined)?.close?.();
    } catch (error) {
      console.error(error);
    }
  }

  /** Whether the frontmatter is edited elsewhere (a properties editor) and hidden in Live Preview. */
  hidesFrontmatter(): boolean {
    return false;
  }

  protected updateMobileToolbar(): void {
    const toolbar = (this.app as unknown as { mobileToolbar?: { update?(): void } }).mobileToolbar;
    try {
      toolbar?.update?.();
    } catch (error) {
      console.error(error);
    }
  }

  /** Called (debounced) after a user edit; the `MarkdownView` level syncs `view.data` and saves. */
  protected onInternalDataChange(): void {}

  /** Called 500 ms after a fold or unfold. */
  protected saveFolds(): void {}

  // --- Context menu -----------------------------------------------------------------------------------

  protected onContextMenu(evt: MouseEvent): boolean {
    if (evt.defaultPrevented) return false;
    return showEditorMenu(this, evt);
  }

  /** Hook called after the `editor-menu` event; subclasses append items. */
  onMenu(_menu: O.Menu): void {}

  /** Observed by name: removes a list marker from pasted text that lands right after one. */
  tryCollapseListMarker(_view: EditorView, text: string): string {
    return this.clipboardManager.tryCollapseListMarker(text);
  }

  /** Observed by name: a URL pasted over a selection becomes a link around it. */
  tryPasteUrl(_view: EditorView, text: string): boolean {
    return this.clipboardManager.tryPasteUrl(text);
  }

  // --- Scroll -----------------------------------------------------------------------------------------

  /** Offset of the first line's top inside the scroller's content (title and properties sit above it). */
  protected contentOffset(): number {
    const scroller = this.cm.scrollDOM;
    return this.cm.documentTop - scroller.getBoundingClientRect().top + scroller.scrollTop;
  }

  /** The 0-based line at the top of the viewport, with the fraction of it that is scrolled past. */
  getScroll(): number {
    const scroller = this.cm.scrollDOM;
    const top = scroller.scrollTop - this.contentOffset();
    if (top <= 0) return 0;
    const block = this.cm.lineBlockAtHeight(top);
    const line = this.cm.state.doc.lineAt(block.from).number - 1;
    return line + (block.height > 0 ? Math.min(0.999, Math.max(0, (top - block.top) / block.height)) : 0);
  }

  applyScroll(scroll: number): void {
    if (!Number.isFinite(scroll) || scroll < 0) return;
    const { doc } = this.cm.state;
    const lineNo = Math.min(doc.lines, Math.floor(scroll) + 1);
    const fraction = scroll - Math.floor(scroll);
    if (scroll == 0) {
      this.cm.scrollDOM.scrollTop = 0;
      return;
    }
    const apply = (): void => {
      const block = this.cm.lineBlockAt(doc.line(lineNo).from);
      this.cm.scrollDOM.scrollTop = this.contentOffset() + block.top + block.height * fraction;
    };
    apply();
    // Heights of lines far away are estimates until they were measured once.
    this.cm.requestMeasure({ read: apply });
  }

  // --- Ephemeral state (design/compat/editor.md §3.5) --------------------------------------------------

  getEphemeralState(state: Record<string, unknown>): Record<string, unknown> {
    const { main } = this.cm.state.selection;
    state.cursor = { from: this.editor.offsetToPos(main.anchor), to: this.editor.offsetToPos(main.head) };
    return state;
  }

  setEphemeralState(state: Record<string, unknown>): void {
    if (!state || !this.cmInit) return;
    const cursor = state.cursor as { from?: O.EditorPosition; to?: O.EditorPosition } | undefined;
    if (cursor && cursor.from) {
      const scroller = this.cm.scrollDOM, top = scroller.scrollTop, left = scroller.scrollLeft;
      this.editor.setSelection(cursor.from, cursor.to);
      scroller.scrollTop = top;
      scroller.scrollLeft = left;
    }
    // On the mobile profile `focus` alone does not focus (the on-screen keyboard would pop up). The
    // profile is mobile on every device here, so a device with a mouse and a hardware keyboard is
    // treated like the desktop app: opening a note puts the caret into it.
    if (state.focus && (!Platform.isMobile || state.focusOnMobile || hasFinePointer())) this.focus();
    if (Object.prototype.hasOwnProperty.call(state, 'scroll') && typeof state.scroll == 'number') this.applyScroll(state.scroll);

    const { doc } = this.cm.state;
    const startLoc = state.startLoc as { line: number; col: number; offset?: number } | undefined;
    const endLoc = state.endLoc as { line: number; col: number; offset?: number } | null | undefined;
    if (startLoc !== undefined && endLoc !== undefined && startLoc) {
      const from = { line: startLoc.line, ch: startLoc.col };
      const to = endLoc ? { line: endLoc.line, ch: endLoc.col } : this.editor.offsetToPos(doc.length);
      this.highlightSearchMatches([{ from, to }]);
    } else if (typeof state.line == 'number' && state.line >= 0) {
      const line = Math.min(state.line, doc.lines - 1);
      this.editor.setCursor(line);
      this.highlightSearchMatches([{ from: { line, ch: 0 }, to: { line, ch: this.editor.getLine(line).length } }]);
      // An empty line has nothing to flash, yet the caret still goes to its start.
      this.editor.setCursor({ line, ch: 0 });
      this.editor.scrollIntoView({ from: { line, ch: 0 }, to: { line, ch: 0 } }, true);
    } else if (state.match && typeof state.match == 'object') {
      const match = state.match as { matches?: Array<[number, number]> };
      const ranges = (match.matches ?? []).map(([from, to]) => ({ from: this.editor.offsetToPos(from), to: this.editor.offsetToPos(to) }));
      if (ranges.length) this.highlightSearchMatches(ranges);
    }
  }

  /**
   * An empty list removes the `is-flashing` highlights; otherwise flashes the ranges (unfolding),
   * puts the cursor at the first range's start and scrolls that range to the centre.
   */
  highlightSearchMatches(ranges: EditorHighlightRange[], scroll: boolean = true, moveCursor: boolean = true, replaceSameClass: boolean = true): void {
    if (!ranges.length) {
      this.editor.removeHighlights('is-flashing');
      return;
    }
    this.editor.addHighlights(ranges, 'is-flashing', replaceSameClass, true);
    const first = ranges[0]!;
    if (moveCursor) this.editor.setCursor(first.from);
    if (scroll) this.editor.scrollIntoView(first, true);
  }

  // --- Visibility ---------------------------------------------------------------------------------------

  show(): void {
    this.editorEl.style.display = '';
    this.cm.requestMeasure();
  }

  hide(): void {
    this.closeSuggest();
    this.editorEl.style.display = 'none';
  }

  showSearch(_replace?: boolean): void {
    if (!this.cmInit) return;
    openSearchPanel(this.cm);
  }

  getFoldInfo(): FoldInfo | null {
    return null;
  }

  applyFoldInfo(_info: FoldInfo): void {}

  // --- History and teardown ---------------------------------------------------------------------------

  /** Remembers the undo history of the current path (the last 20 paths are kept). */
  saveHistory(): void {
    const path = this.path;
    if (!path || !this.cmInit) return;
    const history = this.cm.state.field(historyField as unknown as StateField<unknown>, false);
    if (history === undefined) return;
    savedHistories.delete(path);
    savedHistories.set(path, { doc: this.cm.state.doc, history });
    while (savedHistories.size > MAX_SAVED_HISTORIES) savedHistories.delete(savedHistories.keys().next().value as string);
  }

  /** Moves the editor under another element. */
  reparent(containerEl: HTMLElement): void {
    this.containerEl = containerEl;
    containerEl.appendChild(this.editorEl);
    this.cm.requestMeasure();
  }

  reinit(): void {
    if (!this.cmInit) return;
    const data = this.get();
    const selection = this.cm.state.selection;
    this.localExtensions = null;
    this.set(data, true);
    this.cm.dispatch({ selection: EditorSelection.create(selection.ranges.map((r) => EditorSelection.range(Math.min(r.anchor, data.length), Math.min(r.head, data.length))), selection.mainIndex) });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.saveHistory();
    this.destroyed = true;
    this.closeSuggest();
    this.requestSuggest.cancel();
    this.requestOnInternalDataChange.cancel();
    this.requestSaveFolds.cancel();
    for (const cleanup of this.cleanupFns.splice(0)) {
      try {
        cleanup();
      } catch (error) {
        console.error(error);
      }
    }
    // An editor that is not a view's own (embed, plugin-made) may still be the workspace's active editor.
    if (!(this.owner as unknown as { leaf?: unknown }).leaf) {
      const workspace = anyPhase(this.app.workspace) as unknown as { unsetActiveEditor?(info?: unknown): void } | undefined;
      try {
        workspace?.unsetActiveEditor?.(this.owner);
      } catch {
        // The workspace is gone already.
      }
    }
    this.localExtensions = null;
    this.cm.destroy();
    this.editorEl.detach();
  }

  onload(): void {}

  onunload(): void {
    this.destroy();
  }
}
