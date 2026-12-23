// The file recovery core plugin (design/compat/vault-format.md §2.10): snapshots of the notes
// being edited, kept in IndexedDB on this device, and a browser to bring an earlier version back.
import { debounce, Notice, Plugin, TFile } from '@obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';
import { asInternal } from '@obsidian/internal';
import type * as O from 'obsidian';
import { RecoveryModal } from './modal';
import { FileRecoverySettingTab } from './settings';
import { judge, SnapshotStore } from './store';
import { t } from './strings';

export interface FileRecoveryOptions {
  intervalMinutes?: number;
  keepDays?: number;
}

export const DEFAULT_INTERVAL_MINUTES = 5;
export const DEFAULT_KEEP_DAYS = 7;
const EXTENSIONS = new Set(['md', 'canvas', 'base']);
const MINUTE = 60_000;

/** What a check did: kept the text, found it kept already, left it for a later pass, or could not keep it. */
type Outcome = 'stored' | 'same' | 'wait' | 'failed';

interface SavableView extends O.View {
  file?: O.TFile | null;
  dirty?: boolean;
  save?: () => Promise<void>;
}

export class FileRecoveryPlugin extends Plugin {
  declare options: FileRecoveryOptions;
  store: SnapshotStore | null = null;
  requestSaveOptions = debounce(() => void this.saveData(this.options), 400, true);
  /** Notes that changed inside the interval; looked at again by the once-a-minute pass. */
  private pending = new Set<string>();
  /** One check at a time per note, in order. A check never rejects, so one failure does not skip the next. */
  private queue = new Map<string, Promise<Outcome>>();

  async onload(): Promise<void> {
    this.store = new SnapshotStore(`${asInternal(this.app).appId}-backup`);
    this.addCommand({ id: 'open', name: t('command.open'), icon: 'lucide-history', callback: () => this.openSnapshots() });
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file) => {
        if (!(file instanceof TFile) || !EXTENSIONS.has(file.extension)) return;
        menu.addItem((item) => item.setSection('info').setTitle(t('menu.open')).setIcon('lucide-history').onClick(() => this.openSnapshots(file.path)));
      }),
    );
    this.addSettingTab(new FileRecoverySettingTab(this.app, this));

    // The vault fills after `onload` and announces every file as created; only real changes count.
    this.app.workspace.onLayoutReady(() => {
      if (!this.store) return;
      const consider = (file: O.TAbstractFile | null): void => {
        if (file instanceof TFile && EXTENSIONS.has(file.extension)) void this.consider(file);
      };
      this.registerEvent(this.app.vault.on('modify', consider));
      this.registerEvent(this.app.vault.on('create', consider));
      this.registerEvent(this.app.workspace.on('file-open', consider));
      this.registerEvent(
        this.app.vault.on('rename', (file, oldPath) => {
          if (!(file instanceof TFile)) return;
          if (this.pending.delete(oldPath)) this.pending.add(file.path);
          void this.store?.rename(oldPath, file.path).catch((error: unknown) => console.error(error));
        }),
      );
      this.registerInterval(window.setInterval(() => this.retryPending(), MINUTE));
      this.registerInterval(window.setInterval(() => void this.prune(), 60 * MINUTE));
      void this.prune();
      consider(this.app.workspace.getActiveFile());
    });
  }

  onunload(): void {
    this.requestSaveOptions.run();
    this.pending.clear();
    this.store?.close();
    this.store = null;
  }

  get intervalMinutes(): number {
    const value = Number(this.options.intervalMinutes);
    return Number.isFinite(value) && value > 0 ? value : DEFAULT_INTERVAL_MINUTES;
  }

  get keepDays(): number {
    const value = Number(this.options.keepDays);
    return Number.isFinite(value) && value > 0 ? value : DEFAULT_KEEP_DAYS;
  }

  setOption<K extends keyof FileRecoveryOptions>(key: K, value: number): void {
    this.options[key] = value;
    this.requestSaveOptions();
  }

  /** Opens the snapshot browser, on one note's history when a path is given. */
  openSnapshots(path?: string): void {
    if (this.store) new RecoveryModal(this.app, this, this.store, path).open();
  }

  /** Stores the note's current text when the rules of §2.10 say so; `force` skips the interval. */
  consider(file: O.TFile, force: boolean = false): Promise<Outcome> {
    const path = file.path;
    const run = (this.queue.get(path) ?? Promise.resolve()).then(async (): Promise<Outcome> => {
      const store = this.store;
      if (!store) return 'failed';
      try {
        const data = await this.app.vault.cachedRead(file);
        const newest = await store.latest(path);
        const verdict = judge(newest, data, Date.now(), force ? 0 : this.intervalMinutes * MINUTE);
        // Under `force` the clocks do not matter either: a newest snapshot dated ahead of this one waits for nothing.
        if (verdict === 'wait' && !force) {
          this.pending.add(path);
          return 'wait';
        }
        this.pending.delete(path);
        if (verdict === 'same') return 'same';
        await store.add(path, data);
        return 'stored';
      } catch (error) {
        // A note that vanished in the meantime, or a browser without storage: nothing to keep.
        console.debug('[file-recovery]', path, error);
        return 'failed';
      }
    });
    this.queue.set(path, run);
    void run.finally(() => {
      if (this.queue.get(path) === run) this.queue.delete(path);
    });
    return run;
  }

  /**
   * Puts a snapshot's text back. The note's present text is stored first, so a restore can itself
   * be taken back; a note that no longer exists is created again.
   */
  async restore(path: string, data: string): Promise<void> {
    const vault = this.app.vault;
    const file = vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
        const view = leaf.view as SavableView;
        if (view.file === file && view.dirty && typeof view.save === 'function') await view.save();
      }
      // The present text is replaced only once it is kept: `modify` does not go through the trash.
      if ((await this.consider(file, true)) === 'failed') throw new Error(t('restore.notKept'));
      await vault.modify(file, data);
      return;
    }
    const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    if (folder !== '' && !vault.getAbstractFileByPath(folder)) await vault.createFolder(folder);
    await vault.create(path, data);
  }

  async clearHistory(): Promise<void> {
    this.pending.clear();
    await this.store?.clear();
    new Notice(t('clear.done'));
  }

  private retryPending(): void {
    for (const path of [...this.pending]) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (file instanceof TFile) void this.consider(file);
      else this.pending.delete(path);
    }
  }

  private async prune(): Promise<void> {
    try {
      await this.store?.prune(Date.now() - this.keepDays * 24 * 60 * MINUTE);
    } catch (error) {
      console.debug('[file-recovery]', error);
    }
  }
}

const definition: InternalPluginDefinition = {
  id: 'file-recovery',
  name: t('name'),
  description: t('description'),
  defaultOn: true,
  create: (app, manifest) => new FileRecoveryPlugin(app, manifest),
};
export default definition;
