// The "file properties" pane: the properties block of the note in the main area, the same
// `.metadata-container` a note shows above its text (design/compat/dom-and-css.md §4.4, §5.3).
import type * as O from 'obsidian';
import { ItemView } from '@obsidian';
import { MetadataEditor } from '@obsidian/editor/properties/metadata-editor';
import { NoteFollower, editNoteText, findMarkdownLeaf, findMarkdownView } from '../backlink/kit/active-note';
import { STRINGS } from './strings';

export const FILE_PROPERTIES_VIEW_TYPE = 'file-properties';

export class FilePropertiesView extends ItemView {
  hoverPopover: O.HoverPopover | null = null;
  private editor: MetadataEditor;
  private emptyEl: HTMLElement;
  private follower: NoteFollower;

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.icon = 'lucide-info';
    this.navigation = false;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    this.editor = this.addChild(
      new MetadataEditor({
        app: this.app,
        get file(): O.TFile | null {
          return self.follower?.file ?? null;
        },
        getText: () => this.text(),
        replaceText: (from, to, insert) => this.replaceText(from, to, insert),
        focusBody: () => this.focusNote(),
      }),
    );
    this.contentEl.appendChild(this.editor.containerEl);
    this.emptyEl = this.contentEl.createDiv({ cls: 'pane-empty', text: STRINGS.noFile });
    this.emptyEl.hide();
    this.follower = new NoteFollower(
      this.app,
      this,
      {
        onFile: () => this.show(),
        onText: (_file, text) => this.editor.synchronize(text),
        onRename: () => this.updateHeader(),
      },
      150,
    );
  }

  getViewType(): string {
    return FILE_PROPERTIES_VIEW_TYPE;
  }

  getDisplayText(): string {
    const file = this.follower?.file;
    return file ? STRINGS.filePropertiesOf(file.basename) : STRINGS.fileProperties;
  }

  protected async onOpen(): Promise<void> {
    // A change of mode can swap which text is current; a type change redraws the widgets.
    this.registerEvent(this.app.workspace.on('layout-change', () => this.editor.synchronize(this.text())));
    this.follower.start();
  }

  /** The note is shown only while a Markdown view has it: its text is edited through that view. */
  private view(): ReturnType<typeof findMarkdownView> {
    const file = this.follower.file;
    return file && file.extension === 'md' ? findMarkdownView(this.app, file) : null;
  }

  private text(): string {
    return this.view()?.getViewData() ?? '';
  }

  private show(): void {
    this.updateHeader();
    const view = this.view();
    this.editor.clear();
    this.editor.containerEl.toggle(!!view);
    this.emptyEl.toggle(!view);
    if (view) this.editor.synchronize(view.getViewData());
  }

  private replaceText(from: number, to: number, insert: string): void {
    const file = this.follower.file;
    if (!file) return;
    void editNoteText(this.app, file, (text) => text.slice(0, from) + insert + text.slice(to));
  }

  private focusNote(): void {
    const file = this.follower.file;
    const leaf = file ? findMarkdownLeaf(this.app, file) : null;
    if (leaf) this.app.workspace.setActiveLeaf(leaf, { focus: true });
  }

  private updateHeader(): void {
    (this.leaf as O.WorkspaceLeaf & { updateHeader?(): void }).updateHeader?.();
  }
}
