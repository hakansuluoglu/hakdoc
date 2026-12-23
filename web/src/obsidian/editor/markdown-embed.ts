// The `md` embed creator (design/compat/editor.md §3.6): a note, heading or block shown inside
// another view, with an optional in-place editor. Plugins reach it as
// `app.embedRegistry.embedByExtension.md(ctx, file, subpath)`; Kanban takes the markdown-level edit
// class two prototype steps up from the embed's `editMode`, so the embed's own edit class extends
// `MarkdownEditor` directly.
import { keymap } from '@codemirror/view';
import type { Extension } from '@codemirror/state';
import type * as O from 'obsidian';
import { resolveSubpath } from '../base/cache-helpers';
import { Component } from '../base/component';
import { getFrontMatterInfo } from '../base/frontmatter';
import { setIcon } from '../icons/icons';
import { anyPhase } from '../internal';
import type { EmbedContext, EmbedCreator } from '../markdown/internal';
import { MarkdownRenderer } from '../markdown/renderer';
import { MarkdownEditor } from './edit/markdown-editor';
import type { MarkdownEditorComponent } from './internal';
import { t } from './strings';

/** Embeds nested deeper than this are not rendered (a note that embeds itself). */
const MAX_EMBED_DEPTH = 5;

/** The edit mode of a markdown embed: level 3 of the edit component chain, constructor `(embed)`. */
export class MarkdownEmbedEditView extends MarkdownEditor {
  constructor(embed: MarkdownEmbed) {
    super(embed.app, embed.editorEl, embed);
    // An embed shows a part of a note (or a note inside another): no frontmatter handling.
    this.parseFrontmatter = false;
  }

  getDynamicExtensions(): Extension[] {
    const extensions = super.getDynamicExtensions();
    const embed = this.owner as MarkdownEmbed;
    extensions.push(
      keymap.of([
        {
          key: 'Escape',
          run: () => {
            embed.showPreview(true);
            return true;
          },
        },
      ]),
    );
    return extensions;
  }

  protected onInternalDataChange(): void {
    (this.owner as MarkdownEmbed).text = this.get();
  }
}

export class MarkdownEmbed extends Component {
  app: O.App;
  containerEl: HTMLElement;
  file: O.TFile | null;
  subpath: string;
  state: Record<string, unknown>;
  hoverPopover: O.HoverPopover | null = null;
  /** `showEditor` is a no-op unless this is `true`. */
  editable = false;
  /** Current text of the embedded note (or of the embedded part). */
  text = '';
  titleEl: HTMLElement;
  previewEl: HTMLElement;
  editorEl: HTMLElement;
  linkEl: HTMLElement;
  previewMode: { containerEl: HTMLElement; renderer: Component | null };
  editMode: MarkdownEditorComponent | null = null;
  /** Path of the note that contains the embed. */
  sourcePath: string;
  /** Nesting level of the embed. */
  depth: number;
  /** Never offers an editor (`ctx.displayMode`). */
  displayOnly: boolean;
  /** Offsets of the embedded part inside the file, when a subpath narrows it. */
  private range: { from: number; to: number } | null = null;
  private fullText = '';

  constructor(ctx: EmbedContext, file: O.TFile | null, subpath: string) {
    super();
    this.app = ctx.app;
    this.containerEl = ctx.containerEl;
    this.file = file;
    this.subpath = subpath ?? '';
    this.state = ctx.state ?? {};
    this.sourcePath = ctx.sourcePath ?? '';
    this.depth = ctx.depth ?? 0;
    this.displayOnly = !!ctx.displayMode;

    const el = this.containerEl;
    el.addClass('markdown-embed', 'inline-embed');
    this.titleEl = el.createDiv({ cls: 'embed-title markdown-embed-title' });
    this.previewEl = el.createDiv({ cls: 'markdown-embed-content' });
    this.editorEl = el.createDiv({ cls: 'markdown-embed-content' });
    this.editorEl.hide();
    this.linkEl = el.createDiv({ cls: 'markdown-embed-link', attr: { 'aria-label': t('embed.open-link'), role: 'button', tabindex: '0' } });
    setIcon(this.linkEl, 'lucide-link');
    const preview = this.previewEl.createDiv({ cls: 'markdown-preview-view markdown-rendered show-indentation-guide' });
    this.previewMode = { containerEl: preview, renderer: null };

    const open = (evt: Event): void => {
      evt.preventDefault();
      evt.stopPropagation();
      if (!this.file) return;
      const workspace = anyPhase(this.app.workspace) as unknown as { openLinkText?(linktext: string, sourcePath: string, newLeaf?: unknown): Promise<void> } | undefined;
      void workspace?.openLinkText?.(this.file.path + this.subpath, this.sourcePath, false);
    };
    this.linkEl.addEventListener('click', open);
    this.linkEl.addEventListener('keydown', (evt) => {
      if (evt.key == 'Enter' || evt.key == ' ') open(evt);
    });
  }

  get editor(): O.Editor | undefined {
    return this.editMode?.editor;
  }

  get path(): string {
    return this.file?.path ?? '';
  }

  get scroll(): number {
    return 0;
  }

  /** `'source'` while the editor exists, `'preview'` otherwise. */
  getMode(): O.MarkdownViewModeType {
    return this.editMode ? 'source' : 'preview';
  }

  /** Reads the note, renders it and, with `state.mode: "source"`, opens the editor. Without a file nothing is read. */
  onload(): void | Promise<void> {
    const file = this.file;
    if (!file) {
      this.containerEl.addClass('is-loaded');
      if (this.state.mode == 'source') this.showEditor();
      return;
    }
    this.titleEl.setText(this.subpath ? this.subpath.replace(/^#\^?/, '').replace(/#/g, ' > ') : (file.basename ?? file.name));
    const vault = this.app.vault as unknown as { on?(name: string, cb: (changed: O.TAbstractFile) => void): O.EventRef } | undefined;
    if (vault?.on) {
      this.registerEvent(
        vault.on('modify', (changed) => {
          if (changed === file || changed?.path == file.path) void this.reload();
        }),
      );
    }
    return this.reload().then(() => {
      if (this.state.mode == 'source') this.showEditor();
    });
  }

  private async reload(): Promise<void> {
    const file = this.file;
    if (!file) return;
    let content = '';
    try {
      content = await this.app.vault.cachedRead(file);
    } catch (error) {
      console.error(error);
    }
    this.fullText = content;
    this.range = null;
    let text = content;
    if (this.subpath) {
      const cache = this.app.metadataCache?.getFileCache?.(file);
      const resolved = cache ? resolveSubpath(cache, this.subpath) : null;
      if (resolved) {
        const from = resolved.start.offset, to = resolved.end ? resolved.end.offset : content.length;
        this.range = { from, to };
        text = content.slice(from, to);
      }
    } else {
      // The properties of an embedded note are not part of what is shown.
      const info = getFrontMatterInfo(content);
      if (info.exists) {
        this.range = { from: info.contentStart, to: content.length };
        text = content.slice(info.contentStart);
      }
    }
    this.set(text, false);
    this.containerEl.addClass('is-loaded');
  }

  /** Replaces `text` in both sides. */
  set(text: string, clear: boolean): void {
    this.text = text;
    if (this.editMode) this.editMode.set(text, clear);
    this.renderPreview();
  }

  private renderPreview(): void {
    const target = this.previewMode.containerEl;
    this.previewMode.renderer?.unload();
    this.previewMode.renderer = null;
    target.empty();
    if (this.depth > MAX_EMBED_DEPTH || !this.text) return;
    const renderer = new Component();
    this.previewMode.renderer = renderer;
    renderer.load();
    try {
      const done = MarkdownRenderer.render(this.app, this.text, target, this.path || this.sourcePath, renderer);
      if (done && typeof done.catch == 'function') done.catch((error: unknown) => console.error(error));
    } catch (error) {
      if ((error as Error | undefined)?.name != 'NotImplementedError') console.error(error);
      target.setText(this.text);
    }
  }

  /** Creates the editor if absent and gives it the current text. A no-op unless `editable` is `true`. */
  showEditor(_coords?: unknown): void {
    if (!this.editable || this.displayOnly) return;
    if (!this.editMode) {
      const editMode = new MarkdownEmbedEditView(this);
      this.editMode = editMode as unknown as MarkdownEditorComponent;
      editMode.load();
    }
    this.editMode!.set(this.text, true);
    this.previewEl.hide();
    this.editorEl.show();
  }

  /** Back to the rendered side, optionally writing the text first. */
  showPreview(save?: boolean): void {
    this.destroyEditor(save);
    this.editorEl.hide();
    this.previewEl.show();
    this.renderPreview();
  }

  destroyEditor(save?: boolean): void {
    const editMode = this.editMode;
    if (!editMode) return;
    if (save) this.save(editMode.get());
    this.editMode = null;
    try {
      (editMode as unknown as Component).unload();
    } catch (error) {
      console.error(error);
    }
  }

  /** Writes `text` into the file, replacing the embedded part only. */
  save(text: string, _saved?: boolean): void {
    this.text = text;
    const file = this.file;
    if (!file) return;
    const range = this.range;
    const next = range ? this.fullText.slice(0, range.from) + text + this.fullText.slice(range.to) : text;
    if (next == this.fullText) return;
    if (range) this.range = { from: range.from, to: range.from + text.length };
    this.fullText = next;
    void this.app.vault.modify(file, next).catch((error: unknown) => console.error(error));
  }

  toggleMode(): void {
    if (this.editMode) this.showPreview(true);
    else this.showEditor();
  }

  showSearch(replace?: boolean): void {
    (this.editMode as unknown as { showSearch?(replace?: boolean): void } | null)?.showSearch?.(replace);
  }

  onMarkdownScroll(): void {
    anyPhase(this.app.workspace)?.trigger?.('markdown-scroll', this);
  }

  onunload(): void {
    this.destroyEditor(false);
    this.previewMode.renderer?.unload();
    this.previewMode.renderer = null;
  }
}

/** `(ctx, file, subpath) => embed`; registered for the `md` extension by `registerBuiltins`. */
export const markdownEmbedCreator: EmbedCreator = (ctx, file, subpath) => new MarkdownEmbed(ctx, file, subpath) as unknown as ReturnType<EmbedCreator>;
