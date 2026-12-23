// The templates core plugin (design/compat/vault-format.md §6.2, §6.4). Kanban reads `options`;
// the three `insert…` methods are part of the observed instance (plugin-loader §6.4).
import { debounce, moment, Notice, Plugin, TFile, TFolder } from '@obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';
import { asInternal } from '@obsidian/internal';
import type * as O from 'obsidian';
import { applyChanges, planInsertion } from './insert';
import { TemplatePicker } from './picker';
import { TemplatesSettingTab } from './settings';
import { t } from './strings';
import { DEFAULT_DATE_FORMAT, DEFAULT_TIME_FORMAT, fillTemplate } from './variables';

export interface TemplatesOptions {
  folder?: string;
  dateFormat?: string;
  timeFormat?: string;
}

const ICON = 'lucide-layout-template';

/** The line and column of `offset` in `text`. */
function positionAt(text: string, offset: number): O.EditorPosition {
  let line = 0;
  let lineStart = 0;
  for (let index = text.indexOf('\n'); index !== -1 && index < offset; index = text.indexOf('\n', index + 1)) {
    line += 1;
    lineStart = index + 1;
  }
  return { line, ch: offset - lineStart };
}

/** The editor an argument stands for: an `Editor`, something that has one (a view), or the active one. */
function editorOf(app: O.App, target: unknown): O.Editor | null {
  const candidate = target as { replaceSelection?: unknown; editor?: O.Editor } | null | undefined;
  if (candidate && typeof candidate.replaceSelection === 'function') return candidate as unknown as O.Editor;
  if (candidate?.editor) return candidate.editor;
  return app.workspace.activeEditor?.editor ?? null;
}

export class TemplatesPlugin extends Plugin {
  declare options: TemplatesOptions;
  requestSaveOptions = debounce(() => void this.saveData(this.options), 400, true);

  async onload(): Promise<void> {
    // The reference ids of these three commands carry no plugin prefix.
    const commands = asInternal(this.app).commands;
    const add = (command: O.Command): void => {
      commands.addCommand({ ...command, name: `${t('name')}: ${command.name}` });
      this.register(() => commands.removeCommand(command.id));
    };
    add({ id: 'insert-template', name: t('command.insert'), icon: ICON, editorCallback: (editor, info) => this.chooseTemplate(editor, info.file ?? null) });
    add({ id: 'insert-current-date', name: t('command.date'), icon: 'lucide-calendar', editorCallback: (editor) => this.insertCurrentDate(editor) });
    add({ id: 'insert-current-time', name: t('command.time'), icon: 'lucide-clock', editorCallback: (editor) => this.insertCurrentTime(editor) });

    this.addRibbonIcon(ICON, t('command.insert'), () => {
      const info = this.editingTarget();
      if (!info) new Notice(t('notice.noEditor'));
      else this.chooseTemplate(info.editor, info.file);
    });
    this.addSettingTab(new TemplatesSettingTab(this.app, this));
  }

  onunload(): void {
    this.requestSaveOptions.run();
  }

  // --- The observed instance methods (plugin-loader §6.4) ---------------------------------------

  /** Inserts `template` into the active editor (or the one given), variables filled in. */
  async insertTemplate(template: O.TFile, target?: unknown): Promise<void> {
    const editor = editorOf(this.app, target);
    if (!editor) {
      new Notice(t('notice.noEditor'));
      return;
    }
    const file = (target as { file?: O.TFile | null } | undefined)?.file ?? this.app.workspace.activeEditor?.file ?? null;
    await this.insertInto(editor, file, template);
  }

  insertCurrentDate(target?: unknown): void {
    editorOf(this.app, target)?.replaceSelection(moment().format(this.options.dateFormat || DEFAULT_DATE_FORMAT));
  }

  insertCurrentTime(target?: unknown): void {
    editorOf(this.app, target)?.replaceSelection(moment().format(this.options.timeFormat || DEFAULT_TIME_FORMAT));
  }

  // --- Own surface -------------------------------------------------------------------------------

  /** The configured template folder as a vault path, `''` when none is set, `'/'` for the vault root. */
  getFolderPath(): string {
    const raw = (this.options.folder ?? '').trim();
    if (raw === '') return '';
    const path = raw.replace(/^\/+|\/+$/g, '');
    return path === '' ? '/' : path;
  }

  /** Every Markdown file under the template folder, by path; `null` (after a notice) when the folder is unusable. */
  getTemplates(): { folder: string; files: O.TFile[] } | null {
    const path = this.getFolderPath();
    if (path === '' || path === '/') {
      new Notice(t(path === '' ? 'notice.noFolder' : 'notice.rootFolder'));
      return null;
    }
    const folder = asInternal(this.app).vault.getAbstractFileByPathInsensitive(path);
    if (!(folder instanceof TFolder)) {
      new Notice(t('notice.folderMissing', { folder: path }));
      return null;
    }
    const files: O.TFile[] = [];
    const stack: O.TFolder[] = [folder];
    while (stack.length > 0) {
      for (const child of (stack.pop() as O.TFolder).children) {
        if (child instanceof TFolder) stack.push(child);
        else if (child instanceof TFile && child.extension === 'md') files.push(child);
      }
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    if (files.length === 0) {
      new Notice(t('notice.noTemplates', { folder: folder.path }));
      return null;
    }
    return { folder: folder.path, files };
  }

  setOption<K extends keyof TemplatesOptions>(key: K, value: string): void {
    if (value === '') delete this.options[key];
    else this.options[key] = value;
    this.requestSaveOptions();
  }

  // --- Internals ---------------------------------------------------------------------------------

  /** The editor a template would go into: the active note's, while it is being edited. */
  private editingTarget(): { editor: O.Editor; file: O.TFile | null } | null {
    const info = this.app.workspace.activeEditor as (O.MarkdownFileInfo & { getMode?: () => string }) | null;
    if (!info?.editor) return null;
    if (typeof info.getMode === 'function' && info.getMode() === 'preview') return null;
    return { editor: info.editor, file: info.file ?? null };
  }

  private chooseTemplate(editor: O.Editor, file: O.TFile | null): void {
    const templates = this.getTemplates();
    if (!templates) return;
    new TemplatePicker(this.app, templates.files, templates.folder, (template) => void this.insertInto(editor, file, template)).open();
  }

  private async insertInto(editor: O.Editor, file: O.TFile | null, template: O.TFile): Promise<void> {
    let text: string;
    try {
      text = await this.app.vault.cachedRead(template);
    } catch (error) {
      console.error(error);
      new Notice(t('notice.readFailed', { name: template.basename }));
      return;
    }
    const filled = fillTemplate(text, { title: file?.basename ?? '', dateFormat: this.options.dateFormat, timeFormat: this.options.timeFormat });
    const doc = editor.getValue();
    const plan = planInsertion(doc, editor.posToOffset(editor.getCursor('from')), editor.posToOffset(editor.getCursor('to')), filled);
    const after = applyChanges(doc, plan.changes);
    // One transaction: the properties merge and the body are undone together.
    editor.transaction({
      changes: plan.changes.map((change) => ({ from: editor.offsetToPos(change.from), to: editor.offsetToPos(change.to), text: change.insert })),
      selection: { from: positionAt(after, plan.cursor) },
    });
    editor.focus();
  }
}

const definition: InternalPluginDefinition = {
  id: 'templates',
  name: t('name'),
  description: t('description'),
  defaultOn: true,
  create: (app, manifest) => new TemplatesPlugin(app, manifest),
};
export default definition;
