// The unique note creator core plugin (design/compat/vault-format.md §6.3).
import { debounce, Keymap, moment, normalizePath, Notice, Plugin, TFile, TFolder } from '@obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';
import { asInternal } from '@obsidian/internal';
import type * as O from 'obsidian';
import { fillTemplate, templatePath } from '../templates/variables';
import { DEFAULT_FORMAT, uniqueName } from './naming';
import { UniqueNoteSettingTab } from './settings';
import { t } from './strings';

export interface UniqueNoteOptions {
  format?: string;
  folder?: string;
  template?: string;
}

const COMMAND = 'zk-prefixer';
const ICON = 'lucide-file-plus-2';

export class UniqueNotePlugin extends Plugin {
  declare options: UniqueNoteOptions;
  requestSaveOptions = debounce(() => void this.saveData(this.options), 400, true);
  /** Names handed out while their note is still being created; two quick requests get two notes. */
  private reserved = new Set<string>();

  async onload(): Promise<void> {
    // The reference id carries no plugin prefix.
    const commands = asInternal(this.app).commands;
    commands.addCommand({ id: COMMAND, name: `${t('name')}: ${t('command')}`, icon: ICON, callback: () => void this.createUniqueNote() });
    this.register(() => commands.removeCommand(COMMAND));
    this.addRibbonIcon(ICON, t('command'), (evt) => void this.createUniqueNote(Keymap.isModEvent(evt)));
    this.registerObsidianProtocolHandler('unique', () => void this.createUniqueNote());
    this.addSettingTab(new UniqueNoteSettingTab(this.app, this));
  }

  onunload(): void {
    this.requestSaveOptions.run();
  }

  getFormat(): string {
    const format = this.options.format;
    return typeof format === 'string' && format.trim() !== '' ? format : DEFAULT_FORMAT;
  }

  /** The folder unique notes are created in, or `null` when the configured folder does not exist. */
  getFolder(): O.TFolder | null {
    const configured = (this.options.folder ?? '').trim().replace(/^\/+|\/+$/g, '');
    if (configured === '') return this.app.fileManager.getNewFileParent(this.app.workspace.getActiveFile()?.path ?? '');
    const folder = asInternal(this.app).vault.getAbstractFileByPathInsensitive(normalizePath(configured));
    return folder instanceof TFolder ? folder : null;
  }

  setOption<K extends keyof UniqueNoteOptions>(key: K, value: string): void {
    if (value === '') delete this.options[key];
    else this.options[key] = value;
    this.requestSaveOptions();
  }

  /** Creates the note and opens it, ready to be written in. */
  async createUniqueNote(newLeaf: O.PaneType | boolean = false): Promise<O.TFile | null> {
    const vault = this.app.vault;
    const folder = this.getFolder();
    if (!folder) {
      new Notice(t('notice.folderMissing', { folder: (this.options.folder ?? '').trim() }));
      return null;
    }
    const format = this.getFormat();
    const taken = [...vault.getFiles().map((file) => file.name), ...this.reserved];
    const name = uniqueName(format, moment(), taken);
    if (name === null) {
      new Notice(t('notice.noName', { format }));
      return null;
    }
    const path = normalizePath(`${folder.isRoot() ? '' : `${folder.path}/`}${name}.md`);
    this.reserved.add(`${name}.md`);
    let file: O.TFile;
    try {
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      if (parent !== '' && !vault.getAbstractFileByPath(parent)) await vault.createFolder(parent);
      file = await vault.create(path, await this.templateContent(name));
    } catch (error) {
      console.error(error);
      new Notice(t('notice.createFailed', { path, reason: error instanceof Error ? error.message : String(error) }));
      return null;
    } finally {
      this.reserved.delete(`${name}.md`);
    }
    await this.app.workspace.getLeaf(newLeaf).openFile(file, { active: true, state: { mode: 'source' }, eState: { focus: true } });
    return file;
  }

  /** The template with `{{title}}` as the generated name; date and time always use the default formats here. */
  private async templateContent(title: string): Promise<string> {
    const path = templatePath(this.options.template);
    if (path === '') return '';
    const file = asInternal(this.app).vault.getAbstractFileByPathInsensitive(path);
    if (!(file instanceof TFile)) {
      new Notice(t('notice.templateMissing', { path }));
      return '';
    }
    return fillTemplate(await this.app.vault.cachedRead(file), { title });
  }
}

const definition: InternalPluginDefinition = {
  id: 'zk-prefixer',
  name: t('name'),
  description: t('description'),
  defaultOn: false,
  create: (app, manifest) => new UniqueNotePlugin(app, manifest),
};
export default definition;
