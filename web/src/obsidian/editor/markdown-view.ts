// `MarkdownView` and its edit mode (design/compat/editor.md §3.1, §3.2, §3.5, §3.6).
// `MarkdownEditView` is level 3 of the edit component chain: the markdown-level editor plus the
// properties block, the save plumbing and the scroll reporting of a note tab.
import { scrollPastEnd } from '@codemirror/view';
import type { Extension } from '@codemirror/state';
import type * as O from 'obsidian';
import { resolveSubpath } from '../base/cache-helpers';
import { getFrontMatterInfo } from '../base/frontmatter';
import { parseFrontMatterStringArray } from '../base/frontmatter';
import { Platform } from '../base/platform';
import { debounce } from '../base/util';
import { parseYaml } from '../base/yaml';
import { setIcon } from '../icons/icons';
import { anyPhase, asInternal } from '../internal';
import type { MarkdownPreviewViewConstructor, MarkdownPreviewViewInternal } from '../markdown/internal';
import { MarkdownPreviewView } from '../markdown/preview-view';
import { TextFileView } from '../workspace/views';
import type { CMEditor } from './cm-editor';
import { getEditorConfig } from './config';
import { MarkdownEditor } from './edit/markdown-editor';
import type { FoldInfo, MarkdownViewMode, MarkdownViewState } from './internal';
import { refreshLivePreview } from './live-preview';
import { MetadataEditor } from './properties/metadata-editor';
import { t } from './strings';

const INVALID_FILE_NAME = /[\\/:*?"<>|#^[\]]/;

/** The edit mode of a `MarkdownView`: serves Source mode and Live Preview. */
export class MarkdownEditView extends MarkdownEditor implements O.MarkdownEditView {
  declare view: MarkdownView;
  hoverPopover!: O.HoverPopover;

  constructor(view: O.MarkdownView) {
    super(view.app, (view as unknown as MarkdownView).contentEl, view as unknown as MarkdownEditor['owner']);
    this.view = view as unknown as MarkdownView;
    const scroller = this.cm.scrollDOM;
    const onScroll = (): void => {
      this.isScrolling = true;
      this.scrollerHeight = scroller.clientHeight;
      this.view.onMarkdownScroll();
      this.closeSuggest();
      this.isScrolling = false;
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    this.cleanupFns.push(() => scroller.removeEventListener('scroll', onScroll));
  }

  get file(): O.TFile {
    return this.view.file as O.TFile;
  }

  getDynamicExtensions(): Extension[] {
    const extensions = super.getDynamicExtensions();
    // Lets the last line be scrolled up to the top of the pane.
    extensions.push(scrollPastEnd());
    return extensions;
  }

  /** The properties editor above the content edits the frontmatter, unless it is shown as source text. */
  hidesFrontmatter(): boolean {
    return this.config('propertiesInDocument') != 'source' && !this.view.metadataEditor.hasError;
  }

  protected updateClasses(): void {
    super.updateClasses();
    this.updateReadableLineLength();
    this.editorEl.toggleClass('show-properties', this.config('propertiesInDocument') == 'visible');
  }

  updateReadableLineLength(): void {
    this.editorEl.toggleClass('is-readable-line-width', !!this.config('readableLineLength'));
  }

  onConfigChanged(key: string): void {
    if (key == 'readableLineLength') this.updateReadableLineLength();
    else super.onConfigChanged(key);
  }

  protected onInternalDataChange(): void {
    this.view.onInternalDataChange();
  }

  protected saveFolds(): void {
    this.view.saveFolds();
  }

  protected onBlur(): void {
    super.onBlur();
    // Leaving the editor is a good moment to write pending changes.
    if (this.view.dirty) void this.view.save().catch((error: unknown) => console.error(error));
  }

  getEphemeralState(state: Record<string, unknown>): Record<string, unknown> {
    super.getEphemeralState(state);
    if (this.view.scroll != null) state.scroll = this.view.scroll;
    return state;
  }

  setEphemeralState(state: Record<string, unknown>): void {
    if (state && state.focusMetadata && this.view.metadataEditor.focus()) {
      state = { ...state, focus: false };
    }
    super.setEphemeralState(state);
  }

  /** Rebuilds Live Preview decorations that depend on other files (resolved links, embeds). */
  refresh(): void {
    if (this.cmInit && !this.destroyed) this.cm.dispatch({ effects: refreshLivePreview.of(null) });
  }
}

export class MarkdownView extends TextFileView implements Pick<O.MarkdownView, keyof O.MarkdownView> {
  /** Undocumented static. */
  static VIEW_TYPE = 'markdown' as const;

  declare contentEl: HTMLElement;
  previewMode: O.MarkdownPreviewView & MarkdownViewMode;
  editMode: MarkdownEditView;
  modes: { source: MarkdownEditView; preview: O.MarkdownPreviewView & MarkdownViewMode };
  currentMode: O.MarkdownSubView;
  /** Legacy shim: a plain object holding the editor. */
  sourceMode: { cmEditor: O.Editor };
  hoverPopover: O.HoverPopover | null;
  inlineTitleEl: HTMLElement;
  metadataEditor: MetadataEditor;
  backlinksEl: HTMLElement;
  modeButtonEl: HTMLElement;
  showBacklinks: boolean;
  rawFrontmatter: string;
  dirty: boolean;
  lastSavedData: string | null;
  savePromise: Promise<void> | null;
  isPlaintext: boolean;
  fileBeingRenamed: O.TFile | null;
  initialScope: O.Scope | null;
  canDropAnywhere: boolean;
  /** Last recorded scroll position (a line number with fraction); `null` until one was recorded. */
  scroll: number;
  /** Syncs the properties block and the css classes with the text, shortly after an edit. */
  private requestFrontmatterSync: O.Debouncer<[], void>;

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.hoverPopover = null;
    this.showBacklinks = false;
    this.rawFrontmatter = '';
    this.dirty = false;
    this.lastSavedData = null;
    this.savePromise = null;
    this.isPlaintext = false;
    this.fileBeingRenamed = null;
    this.initialScope = this.scope ?? null;
    this.canDropAnywhere = false;
    this.scroll = null as unknown as number;
    this.data ??= '';
    this.requestFrontmatterSync = debounce(() => this.syncFrontmatter(), 250, true);

    const container = this.containerEl;
    container?.setAttribute('data-type', 'markdown');

    this.metadataEditor = new MetadataEditor({
      app: this.app,
      get file(): O.TFile | null {
        return self.file;
      },
      getText: () => this.getViewData(),
      replaceText: (from, to, insert) => this.replaceText(from, to, insert),
      focusBody: () => this.editMode.focus(),
    });
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    this.inlineTitleEl = this.createInlineTitle();
    this.backlinksEl = createDiv({ cls: 'embedded-backlinks' });
    this.backlinksEl.hide();

    this.editMode = new MarkdownEditView(this as unknown as O.MarkdownView);
    this.previewMode = this.createPreviewMode();
    this.modes = { source: this.editMode, preview: this.previewMode };
    this.sourceMode = { cmEditor: this.editMode.editor };
    this.addChild(this.metadataEditor);
    this.addChild(this.editMode);
    this.addChild(this.previewMode as unknown as O.Component);

    const initial = getEditorConfig(this.app, 'defaultViewMode') == 'preview' ? 'preview' : 'source';
    this.currentMode = this.modes[initial];
    this.modeButtonEl = this.addAction('lucide-book-open', t('mode.toggle.to-read'), () => this.toggleMode());
    this.showMode(initial);

    const vault = this.app.vault as unknown as { on?(name: string, cb: (key: string) => void): O.EventRef } | undefined;
    if (vault?.on) this.registerEvent(vault.on('config-changed', (key) => this.onConfigChanged(key)));
    const cache = this.app.metadataCache as unknown as { on?(name: string, cb: () => void): O.EventRef } | undefined;
    if (cache?.on) this.registerEvent(cache.on('resolved', () => this.editMode.refresh()));
  }

  /** The reading view is another owner's class; it is constructed with this view as its owner. */
  private createPreviewMode(): O.MarkdownPreviewView & MarkdownViewMode {
    const Preview = MarkdownPreviewView as unknown as MarkdownPreviewViewConstructor;
    return new Preview(this as unknown as ConstructorParameters<MarkdownPreviewViewConstructor>[0]) as MarkdownPreviewViewInternal;
  }

  /** The editor exists in every mode, also in reading view. */
  get editor(): CMEditor {
    return this.editMode.editor;
  }

  getViewType(): string {
    return MarkdownView.VIEW_TYPE;
  }

  getMode(): O.MarkdownViewModeType {
    return (this.currentMode as MarkdownViewMode).type;
  }

  // --- State ----------------------------------------------------------------------------------------

  getState(): MarkdownViewState & Record<string, unknown> {
    const state = super.getState() as Record<string, unknown>;
    state.mode = this.getMode();
    state.source = this.editMode.sourceMode;
    state.backlinks = this.showBacklinks;
    return state as MarkdownViewState & Record<string, unknown>;
  }

  async setState(state: any, result: O.ViewStateResult): Promise<void> {
    if (state && typeof state == 'object') {
      if (typeof state.source == 'boolean' && state.source != this.editMode.sourceMode) {
        this.editMode.toggleSource();
        this.updateProperties();
      }
      if (typeof state.backlinks == 'boolean') this.showBacklinks = state.backlinks;
    }
    await super.setState(state, result);
    if (state && typeof state == 'object' && typeof state.mode == 'string' && state.mode in this.modes && state.mode != this.getMode()) {
      await this.setMode(this.modes[state.mode as O.MarkdownViewModeType]);
    }
  }

  /** Switches between the edit mode and the reading view. */
  async setMode(mode: MarkdownViewMode | O.MarkdownSubView): Promise<void> {
    const next = mode as MarkdownViewMode;
    const previous = this.currentMode as MarkdownViewMode;
    if (next === previous) return;
    let folds: FoldInfo | null = null;
    try {
      // Leaving the editor: write the file first, then carry the folds over.
      if (previous === this.editMode && this.dirty) await this.save();
      folds = previous.getFoldInfo?.() ?? null;
      if (folds && this.file) asInternal(this.app).foldManager?.save(this.file, folds);
    } catch (error) {
      console.error(error);
    }
    this.currentMode = next;
    this.showMode(next.type);
    try {
      next.set(this.data, false);
      if (this.scroll != null) next.applyScroll(this.scroll);
      if (folds) next.applyFoldInfo(folds);
    } catch (error) {
      console.error(error);
    }
  }

  /** Shows one mode's subtree and hides the other; both stay in `.view-content`. */
  private showMode(type: O.MarkdownViewModeType): void {
    const shown = this.modes[type] as MarkdownViewMode;
    const hidden = this.modes[type == 'source' ? 'preview' : 'source'] as MarkdownViewMode;
    try {
      hidden.hide?.();
    } catch (error) {
      console.error(error);
    }
    try {
      shown.show?.();
    } catch (error) {
      console.error(error);
    }
    this.containerEl?.setAttribute('data-mode', type);
    this.mountHeader(type);
    if (this.modeButtonEl) {
      const reading = type == 'preview';
      this.modeButtonEl.setAttribute('aria-label', reading ? t('mode.toggle.to-edit') : t('mode.toggle.to-read'));
      try {
        setIcon(this.modeButtonEl, reading ? 'lucide-edit-3' : 'lucide-book-open');
      } catch {
        // The icon set is not available in this context.
      }
    }
    this.updateProperties();
  }

  /** Puts the inline title and the properties block where the shown mode displays them. */
  private mountHeader(type: O.MarkdownViewModeType): void {
    const header = (this.previewMode as Partial<MarkdownPreviewViewInternal>).headerEl;
    if (type == 'preview' && header) {
      header.append(this.inlineTitleEl, this.metadataEditor.containerEl);
      return;
    }
    const sizer = this.editMode.sizerEl;
    sizer.prepend(this.inlineTitleEl, this.metadataEditor.containerEl);
    if (this.backlinksEl.parentElement !== sizer) sizer.appendChild(this.backlinksEl);
  }

  toggleMode(): void {
    const mode = this.getMode() == 'source' ? 'preview' : 'source';
    const leaf = this.leaf as unknown as { getViewState?(): O.ViewState; setViewState?(state: O.ViewState, eState?: unknown): Promise<void> } | undefined;
    if (leaf?.getViewState && leaf.setViewState) {
      const viewState = leaf.getViewState();
      void leaf.setViewState({ ...viewState, state: { ...(viewState.state ?? {}), mode } }, { focus: true });
      return;
    }
    void this.setMode(this.modes[mode]);
  }

  canShowProperties(): boolean {
    if (this.getMode() == 'source' && this.editMode.sourceMode) return false;
    return getEditorConfig(this.app, 'propertiesInDocument') == 'visible';
  }

  private updateProperties(): void {
    this.metadataEditor?.containerEl.toggle(this.canShowProperties());
    if (this.inlineTitleEl) this.inlineTitleEl.spellcheck = !!getEditorConfig(this.app, 'spellcheck');
  }

  updateOptions(): void {
    for (const mode of Object.values(this.modes) as MarkdownViewMode[]) {
      try {
        mode.updateOptions?.();
      } catch (error) {
        console.error(error);
      }
    }
    this.updateProperties();
  }

  private onConfigChanged(key: string): void {
    if (key == 'propertiesInDocument' || key == 'spellcheck') this.updateProperties();
  }

  // --- Data -------------------------------------------------------------------------------------------

  getViewData(): string {
    if (this.currentMode === this.editMode) return this.editMode.cmInit ? this.editMode.get() : this.data;
    return this.data;
  }

  setViewData(data: string, clear: boolean): void {
    this.data = data;
    if (clear) {
      this.dirty = false;
      this.lastSavedData = data;
      this.scroll = null as unknown as number;
      this.metadataEditor.clear();
      for (const mode of Object.values(this.modes) as MarkdownViewMode[]) {
        try {
          mode.set(data, true);
        } catch (error) {
          if (mode === this.editMode) throw error;
          console.error(error);
        }
      }
      this.syncFrontmatter();
      const folds = this.file ? asInternal(this.app).foldManager?.load(this.file) : null;
      if (folds) {
        try {
          (this.currentMode as MarkdownViewMode).applyFoldInfo(folds);
        } catch (error) {
          console.error(error);
        }
      }
      this.updateInlineTitle();
      return;
    }
    (this.currentMode as MarkdownViewMode).set(data, false);
    this.syncFrontmatter();
  }

  clear(): void {
    this.editMode.saveHistory();
    for (const mode of Object.values(this.modes) as MarkdownViewMode[]) {
      try {
        mode.clear();
      } catch (error) {
        console.error(error);
      }
    }
    this.data = '';
    this.dirty = false;
    this.metadataEditor.clear();
  }

  /** Called by the edit mode after a user edit: syncs `data` and asks for a save. */
  onInternalDataChange(): void {
    const data = this.editMode.get();
    if (data === this.data) return;
    this.data = data;
    this.dirty = true;
    this.requestSave?.();
    this.requestFrontmatterSync();
    if (this.file) anyPhase(this.app.workspace)?.trigger?.('quick-preview', this.file, data);
  }

  /** Called by the reading view when it changed the text itself (a task checkbox, `ctx.replace`). */
  onPreviewDataChange(data: string): void {
    if (data === this.data) return;
    this.data = data;
    this.dirty = true;
    try {
      if (this.editMode.cmInit) this.editMode.set(data, false);
    } catch (error) {
      console.error(error);
    }
    this.requestSave?.();
    this.requestFrontmatterSync();
  }

  async save(clear?: boolean): Promise<void> {
    const pending = super.save(clear);
    this.savePromise = pending;
    try {
      await pending;
      this.dirty = false;
      this.lastSavedData = this.data;
    } finally {
      if (this.savePromise === pending) this.savePromise = null;
    }
  }

  /** Replaces a range of the note text on behalf of the properties block. */
  private replaceText(from: number, to: number, insert: string): void {
    if (this.editMode.cmInit && this.editMode.get() == this.data) {
      this.editMode.cm.dispatch({ changes: { from, to, insert }, userEvent: 'input.properties' });
      // The debounced path would do it too; the properties block expects the text right away.
      this.onInternalDataChange();
      return;
    }
    const data = this.data.slice(0, from) + insert + this.data.slice(to);
    this.onPreviewDataChange(data);
    try {
      if (this.currentMode !== this.editMode) (this.currentMode as MarkdownViewMode).set(data, false);
    } catch (error) {
      console.error(error);
    }
  }

  /** Re-reads the frontmatter: the properties block, `cssclasses`, `rawFrontmatter`. */
  private syncFrontmatter(): void {
    const text = this.data;
    const info = getFrontMatterInfo(text);
    this.rawFrontmatter = info.exists ? info.frontmatter : '';
    const hadError = this.metadataEditor.hasError;
    this.metadataEditor.synchronize(text);
    let classes: string[] = [];
    if (info.exists && !this.metadataEditor.hasError) {
      try {
        const frontmatter = parseYaml(info.frontmatter);
        classes = parseFrontMatterStringArray(frontmatter, /^cssclass(es)?$/i) ?? [];
      } catch {
        classes = [];
      }
    }
    this.editMode.setCssClass(classes);
    // Unreadable frontmatter is shown as text in Live Preview, readable frontmatter is hidden.
    if (hadError != this.metadataEditor.hasError) this.editMode.refresh();
  }

  // --- Folds, scroll, ephemeral state -----------------------------------------------------------------

  saveFolds(): void {
    if (!this.file) return;
    const info = (this.currentMode as MarkdownViewMode).getFoldInfo?.();
    if (info) asInternal(this.app).foldManager?.save(this.file, info);
  }

  onMarkdownScroll(): void {
    try {
      this.scroll = (this.currentMode as MarkdownViewMode).getScroll();
    } catch {
      // The mode cannot report a position right now.
    }
    anyPhase(this.app.workspace)?.trigger?.('markdown-scroll', this);
  }

  getEphemeralState(): Record<string, unknown> {
    const state = super.getEphemeralState() ?? {};
    try {
      (this.currentMode as MarkdownViewMode).getEphemeralState?.(state);
    } catch (error) {
      console.error(error);
    }
    if (this.scroll != null) state.scroll = this.scroll;
    return state;
  }

  setEphemeralState(state: any): void {
    if (!state || typeof state != 'object') {
      super.setEphemeralState(state);
      return;
    }
    // 1. `rename`: focus the inline title when it is visible and the view is at the top.
    if (state.rename && this.inlineTitleEl.isShown() && (this.scroll ?? 0) == 0) {
      this.focusInlineTitle(state.rename);
      delete state.rename;
    }
    // 2. the base view.
    super.setEphemeralState(state);
    // 3. `subpath` → line / startLoc / endLoc.
    if (typeof state.subpath == 'string' && state.subpath && this.file) {
      const cache = this.app.metadataCache?.getFileCache?.(this.file);
      const resolved = cache ? resolveSubpath(cache, state.subpath) : null;
      if (resolved) {
        state.line = resolved.start.line;
        state.startLoc = resolved.start;
        state.endLoc = resolved.end ?? null;
      }
    }
    // 4. the current mode.
    try {
      (this.currentMode as MarkdownViewMode).setEphemeralState?.(state);
    } catch (error) {
      console.error(error);
    }
    // 5. an own `scroll` key is recorded on the view.
    if (Object.prototype.hasOwnProperty.call(state, 'scroll') && typeof state.scroll == 'number') this.scroll = state.scroll;
  }

  showSearch(replace: boolean = false): void {
    (this.currentMode as MarkdownViewMode).showSearch?.(replace);
  }

  undo(): void {
    this.editMode.editor.undo();
  }

  redo(): void {
    this.editMode.editor.redo();
  }

  // --- File lifecycle -------------------------------------------------------------------------------------

  async onLoadFile(file: O.TFile): Promise<void> {
    await super.onLoadFile(file);
    this.updateInlineTitle();
  }

  async onUnloadFile(file: O.TFile): Promise<void> {
    try {
      this.saveFolds();
      this.editMode.saveHistory();
    } catch (error) {
      console.error(error);
    }
    await super.onUnloadFile(file);
  }

  async onRename(file: O.TFile): Promise<void> {
    await super.onRename?.(file);
    this.updateInlineTitle();
  }

  // --- Inline title -----------------------------------------------------------------------------------------

  private createInlineTitle(): HTMLElement {
    const el = createDiv({
      cls: 'inline-title',
      attr: { contenteditable: 'true', tabindex: '-1', enterkeyhint: 'done', role: 'textbox', 'aria-label': 'Note title' },
    });
    el.spellcheck = !!getEditorConfig(this.app, 'spellcheck');
    el.addEventListener('keydown', (evt) => {
      if (evt.isComposing) return;
      if (evt.key == 'Enter' || evt.key == 'ArrowDown') {
        evt.preventDefault();
        el.blur();
        if (this.getMode() == 'source') this.editMode.focus();
      } else if (evt.key == 'Escape') {
        evt.preventDefault();
        this.updateInlineTitle();
        el.blur();
      }
    });
    el.addEventListener('paste', (evt) => {
      // Titles are one line of plain text.
      evt.preventDefault();
      const text = (evt.clipboardData?.getData('text/plain') ?? '').replace(/[\r\n]+/g, ' ');
      activeDocument.execCommand?.('insertText', false, text);
    });
    el.addEventListener('blur', () => void this.renameFromInlineTitle());
    return el;
  }

  private updateInlineTitle(): void {
    const name = this.file?.basename ?? '';
    if (this.inlineTitleEl.textContent != name) this.inlineTitleEl.setText(name);
  }

  private focusInlineTitle(where: unknown): void {
    const el = this.inlineTitleEl;
    el.focus();
    const selection = el.ownerDocument.getSelection();
    if (!selection) return;
    const range = el.ownerDocument.createRange();
    range.selectNodeContents(el);
    if (where == 'start') range.collapse(true);
    else if (where == 'end') range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  private notify(message: string): void {
    const Notice = (window as unknown as { Notice?: new (message: string) => unknown }).Notice;
    try {
      if (Notice) new Notice(message);
      else console.warn(message);
    } catch {
      console.warn(message);
    }
  }

  private async renameFromInlineTitle(): Promise<void> {
    const file = this.file;
    if (!file) return;
    const name = (this.inlineTitleEl.textContent ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (!name || name == file.basename) {
      this.updateInlineTitle();
      return;
    }
    if (INVALID_FILE_NAME.test(name) || name.startsWith('.')) {
      this.notify(t('title.invalid', { chars: '* " \\ / < > : | ? # ^ [ ]' }));
      this.updateInlineTitle();
      return;
    }
    const folder = file.parent && file.parent.path != '/' ? `${file.parent.path}/` : '';
    const path = `${folder}${name}.${file.extension}`;
    if (this.app.vault.getAbstractFileByPath(path)) {
      this.notify(t('title.exists'));
      this.updateInlineTitle();
      return;
    }
    this.fileBeingRenamed = file;
    try {
      await this.app.fileManager.renameFile(file, path);
    } catch (error) {
      this.notify(t('title.rename-failed', { error: error instanceof Error ? error.message : String(error) }));
      this.updateInlineTitle();
    } finally {
      this.fileBeingRenamed = null;
    }
  }

  /** Whether the phone profile is active; kept for callers that size controls by it. */
  get isPhone(): boolean {
    return Platform.isPhone;
  }
}
