// The daily notes core plugin (design/compat/vault-format.md §6.1, §6.4). Calendar, Kanban and
// Templater read `options` and call the instance methods below (plugin-loader §6.4).
import { debounce, Keymap, moment, Notice, Plugin, TFile, TFolder } from '@obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';
import { asInternal } from '@obsidian/internal';
import type * as O from 'obsidian';
import { fillTemplate, templatePath } from '../templates/variables';
import { dateOfPath, datedPaths, folderOf, formatOf, neighbour, noteName, notePath, type DatedPath, type Moment } from './dates';
import { DailyNotesSettingTab } from './settings';
import { t } from './strings';

export interface DailyNotesOptions {
  format?: string;
  folder?: string;
  template?: string;
  /** Legacy "open on startup"; migrated to the vault setting `openBehavior` on load. */
  autorun?: boolean;
}

const COMMAND_TODAY = 'daily-notes';
const ICON = 'lucide-calendar-days';

export class DailyNotesPlugin extends Plugin {
  declare options: DailyNotesOptions;
  /** Creations in flight by path, so two quick requests for one day end in one note. */
  private creating = new Map<string, Promise<O.TFile | null>>();
  requestSaveOptions = debounce(() => void this.saveData(this.options), 400, true);

  async onload(): Promise<void> {
    this.migrateAutorun();

    // The reference id has no plugin prefix; app start-up runs it by this id (`openBehavior: daily`).
    const commands = asInternal(this.app).commands;
    commands.addCommand({ id: COMMAND_TODAY, name: `${t('name')}: ${t('command.today')}`, icon: ICON, callback: () => void this.openDailyNote() });
    this.register(() => commands.removeCommand(COMMAND_TODAY));
    this.addCommand({ id: 'goto-prev', name: t('command.previous'), icon: 'lucide-calendar-minus', callback: () => void this.gotoPreviousExisting(this.referenceDate()) });
    this.addCommand({ id: 'goto-next', name: t('command.next'), icon: 'lucide-calendar-plus', callback: () => void this.gotoNextExisting(this.referenceDate()) });

    this.addRibbonIcon(ICON, t('command.today'), (evt) => void this.openDailyNote(moment(), Keymap.isModEvent(evt)));
    this.registerObsidianProtocolHandler('daily', () => void this.openDailyNote());
    this.addSettingTab(new DailyNotesSettingTab(this.app, this));
  }

  onunload(): void {
    this.requestSaveOptions.run();
  }

  // --- What other plugins call (plugin-loader §6.4) ---------------------------------------------

  /** The Moment.js format of the note path below the folder, without `.md`. */
  getFormat(): string {
    return formatOf(this.options.format);
  }

  /** The folder daily notes live in, or `null` when the configured folder does not exist. */
  getFolder(): O.TFolder | null {
    const configured = folderOf(this.options.folder);
    if (configured === '') return this.app.fileManager.getNewFileParent('');
    const folder = asInternal(this.app).vault.getAbstractFileByPathInsensitive(configured);
    return folder instanceof TFolder ? folder : null;
  }

  /** The daily note of `date` (today when omitted), created from the template when it does not exist. */
  async getDailyNote(date?: Moment): Promise<O.TFile | null> {
    return (await this.ensureDailyNote(date ?? moment()))?.file ?? null;
  }

  /** Calls `callback(file, date)` for every existing daily note, oldest first. */
  iterateDailyNotes(callback: (file: O.TFile, date: Moment) => unknown): void {
    for (const entry of this.existingNotes()) {
      const file = this.app.vault.getAbstractFileByPath(entry.path);
      if (file instanceof TFile) callback(file, entry.date);
    }
  }

  /** Opens the closest daily note after the day of `date`. Kanban calls it. */
  async gotoNextExisting(date: Moment): Promise<void> {
    await this.gotoExisting(date, 1);
  }

  /** Opens the closest daily note before the day of `date`. Kanban calls it. */
  async gotoPreviousExisting(date: Moment): Promise<void> {
    await this.gotoExisting(date, -1);
  }

  // --- Own surface -------------------------------------------------------------------------------

  /** Opens the daily note of `date`, creating it first when needed. */
  async openDailyNote(date: Moment = moment(), newLeaf: O.PaneType | boolean = false): Promise<O.TFile | null> {
    const result = await this.ensureDailyNote(date);
    if (!result) return null;
    const leaf = this.app.workspace.getLeaf(newLeaf);
    // A note that was just created opens ready to be written in.
    await leaf.openFile(result.file, result.created ? { active: true, state: { mode: 'source' }, eState: { focus: true } } : { active: true });
    return result.file;
  }

  /** The day a file stands for under the current settings, or `null` when it is not a daily note. */
  getDateOfFile(file: O.TFile | null): Moment | null {
    if (!file) return null;
    const folder = this.getFolder();
    if (!folder) return null;
    return dateOfPath(file.path, folder.isRoot() ? '' : folder.path, this.getFormat());
  }

  setOption<K extends keyof DailyNotesOptions>(key: K, value: DailyNotesOptions[K] | ''): void {
    // A cleared field removes the key: consumers apply their own defaults to a missing one.
    if (value === '' || value === undefined) delete this.options[key];
    else this.options[key] = value as DailyNotesOptions[K];
    this.requestSaveOptions();
  }

  // --- Internals ---------------------------------------------------------------------------------

  private migrateAutorun(): void {
    if (!Object.prototype.hasOwnProperty.call(this.options, 'autorun')) return;
    const vault = asInternal(this.app).vault;
    if (this.options.autorun === true && !vault.getConfig('openBehavior')) vault.setConfig('openBehavior', 'daily');
    delete this.options.autorun;
    void this.saveData(this.options);
  }

  /** The active note's day when it is a daily note, today otherwise. */
  private referenceDate(): Moment {
    return this.getDateOfFile(this.app.workspace.getActiveFile()) ?? moment();
  }

  private existingNotes(): DatedPath[] {
    const folder = this.getFolder();
    if (!folder) return [];
    const paths: string[] = [];
    const stack: O.TFolder[] = [folder];
    while (stack.length > 0) {
      for (const child of (stack.pop() as O.TFolder).children) {
        if (child instanceof TFolder) stack.push(child);
        else if (child instanceof TFile && child.extension === 'md') paths.push(child.path);
      }
    }
    return datedPaths(paths, folder.isRoot() ? '' : folder.path, this.getFormat());
  }

  private async gotoExisting(date: Moment, direction: -1 | 1): Promise<void> {
    const target = neighbour(this.existingNotes(), date, direction);
    const file = target ? this.app.vault.getAbstractFileByPath(target.path) : null;
    if (!(file instanceof TFile)) {
      new Notice(t(direction === 1 ? 'notice.noNext' : 'notice.noPrevious'));
      return;
    }
    await this.app.workspace.getLeaf(false).openFile(file, { active: true });
  }

  private async ensureDailyNote(date: Moment): Promise<{ file: O.TFile; created: boolean } | null> {
    const vault = asInternal(this.app).vault;
    const folder = this.getFolder();
    if (!folder) {
      new Notice(t('notice.folderMissing', { folder: folderOf(this.options.folder) }));
      return null;
    }
    const name = noteName(date, this.getFormat());
    const path = notePath(folder.isRoot() ? '' : folder.path, name);
    const existing = vault.getAbstractFileByPathInsensitive(path);
    if (existing instanceof TFile) return { file: existing, created: false };

    let pending = this.creating.get(path);
    const first = !pending;
    if (!pending) {
      pending = this.createDailyNote(path, name).finally(() => this.creating.delete(path));
      this.creating.set(path, pending);
    }
    const file = await pending;
    return file ? { file, created: first } : null;
  }

  private async createDailyNote(path: string, name: string): Promise<O.TFile | null> {
    const vault = this.app.vault;
    try {
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      // A format with `/` files the note in subfolders of the daily folder; those are created on demand.
      if (parent !== '' && !vault.getAbstractFileByPath(parent)) await vault.createFolder(parent);
      return await vault.create(path, await this.templateContent(name));
    } catch (error) {
      // Another client may have created the note in the meantime.
      const raced = asInternal(this.app).vault.getAbstractFileByPathInsensitive(path);
      if (raced instanceof TFile) return raced;
      console.error(error);
      new Notice(t('notice.createFailed', { path, reason: error instanceof Error ? error.message : String(error) }));
      return null;
    }
  }

  /** The template with its variables filled in; `{{date}}` and `{{time}}` always use the default formats here. */
  private async templateContent(title: string): Promise<string> {
    const path = templatePath(this.options.template);
    if (path === '') return '';
    const file = asInternal(this.app).vault.getAbstractFileByPathInsensitive(path);
    if (!(file instanceof TFile)) {
      new Notice(t('notice.templateMissing', { path }));
      return '';
    }
    try {
      return fillTemplate(await this.app.vault.cachedRead(file), { title });
    } catch (error) {
      console.error(error);
      new Notice(t('notice.templateMissing', { path }));
      return '';
    }
  }
}

const definition: InternalPluginDefinition = {
  id: 'daily-notes',
  name: t('name'),
  description: t('description'),
  defaultOn: true,
  create: (app, manifest) => new DailyNotesPlugin(app, manifest),
};
export default definition;
