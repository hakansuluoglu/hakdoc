// The sync panel: the state in words, every change that is still only on this device (with retry
// and discard), the conflict copies made since the app was opened (with "open both"), and the
// version with its update.
import type * as O from 'obsidian';
import { setIcon } from '../obsidian/icons/icons';
import type { AppInternal } from '../obsidian/internal';
import { Modal } from '../obsidian/ui/modal';
import { Notice } from '../obsidian/ui/notice';
import { confirm } from '../obsidian/ui/widgets';
import type { QueuedWriteInfo } from '../obsidian/vault/internal';
import { baseName, openBoth } from './conflicts';
import { checkForUpdate, onUpdateState, servedVersion, updateState } from './service-worker';
import { formatSize, relativeTime, t } from './strings';
import { isSettingsPath, type SyncStatus } from './sync-status';

interface QueueAdapter {
  queuedWrites(): QueuedWriteInfo[];
  retryFailed(path: string): Promise<void>;
  discardQueued(path: string): Promise<void>;
  probe?: () => Promise<boolean>;
  flush?: () => Promise<void>;
}

function folderOf(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? '' : path.slice(0, index);
}

export class SyncPanel extends Modal {
  private status: SyncStatus;
  /** Saves the open editors and applies the waiting version; `false` when it did not reload (update.ts). */
  private reloadForUpdate: () => Promise<boolean>;
  private disposers: Array<() => void> = [];
  private stateEl!: HTMLElement;
  private queueEl!: HTMLElement;
  private conflictsEl!: HTMLElement;
  private updateEl!: HTMLElement;
  private checking = false;

  constructor(app: AppInternal, status: SyncStatus, reloadForUpdate: () => Promise<boolean>) {
    super(app);
    this.status = status;
    this.reloadForUpdate = reloadForUpdate;
    this.modalEl.addClass('mod-sync');
  }

  private get host(): AppInternal {
    return this.app as AppInternal;
  }

  private get adapter(): QueueAdapter {
    return this.host.vault.adapter as unknown as QueueAdapter;
  }

  onOpen(): void {
    this.setTitle(t('panel.title'));
    this.contentEl.empty();
    this.stateEl = this.contentEl.createDiv('sync-panel-state');
    this.queueEl = this.contentEl.createDiv('sync-panel-section');
    this.conflictsEl = this.contentEl.createDiv('sync-panel-section');
    this.updateEl = this.contentEl.createDiv('sync-panel-section');

    const vault = this.host.vault;
    const refs = [
      vault.on('hakdoc:sync', () => this.renderQueue()),
      vault.on('hakdoc:write-failed', () => this.renderQueue()),
      vault.on('hakdoc:conflict', () => this.renderConflicts()),
    ];
    this.disposers.push(() => refs.forEach((ref) => vault.offref(ref)));
    this.disposers.push(this.status.onChange(() => this.renderState()));
    this.disposers.push(onUpdateState(() => this.renderUpdate()));
    this.renderQueue();
    this.renderConflicts();
    this.renderUpdate();
  }

  onClose(): void {
    for (const dispose of this.disposers.splice(0)) dispose();
    this.contentEl.empty();
  }

  private renderState(): void {
    const el = this.stateEl;
    const display = this.status.display;
    el.empty();
    el.dataset.syncKind = display.kind;
    setIcon(el.createDiv('sync-panel-state-icon'), display.icon);
    const text = el.createDiv('sync-panel-state-text');
    text.createDiv({ cls: 'sync-panel-state-label', text: display.label });
    text.createDiv({ cls: 'sync-panel-state-detail', text: display.detail });
    const snapshot = this.status.snapshot;
    if (!snapshot.online || snapshot.pending > 0 || snapshot.settingsPending > 0) {
      const button = el.createEl('button', { cls: 'sync-panel-check', text: t(this.checking ? 'panel.checking' : 'panel.check-now'), attr: { type: 'button' } });
      button.disabled = this.checking;
      button.addEventListener('click', () => void this.checkConnection());
    }
  }

  private async checkConnection(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    this.renderState();
    try {
      const online = (await this.adapter.probe?.()) ?? false;
      if (online) await this.adapter.flush?.();
    } catch (error) {
      console.error(error);
    } finally {
      this.checking = false;
      this.status.refresh(true);
      if (this.stateEl.isConnected) this.renderState();
    }
  }

  private renderQueue(): void {
    const el = this.queueEl;
    el.empty();
    const entries = this.adapter.queuedWrites();
    const configDir = this.host.vault.configDir;
    const content = entries.filter((entry) => !isSettingsPath(entry.path, configDir));
    const settings = entries.filter((entry) => isSettingsPath(entry.path, configDir));
    const header = el.createDiv('sync-panel-section-header');
    header.createEl('h3', { cls: 'sync-panel-heading', text: t('panel.queue-title') });
    const failed = entries.filter((entry) => entry.state === 'failed');
    if (failed.length > 1) {
      const all = header.createEl('button', { cls: 'sync-panel-retry-all', text: t('panel.retry-all'), attr: { type: 'button' } });
      all.addEventListener('click', () => {
        void Promise.all(failed.map((entry) => this.adapter.retryFailed(entry.path))).catch((error: unknown) => console.error(error));
      });
    }
    if (content.length === 0) {
      el.createDiv({ cls: 'sync-panel-empty', text: t('panel.queue-empty') });
    } else {
      const list = el.createEl('ul', { cls: 'sync-panel-list' });
      for (const entry of content) this.renderEntry(list, entry);
    }
    // Settings and the workspace layout travel the same way; they are listed apart so that the
    // user's own changes are not lost among them.
    if (settings.length > 0) {
      el.createEl('h3', { cls: 'sync-panel-heading', text: t('panel.settings-title') });
      const list = el.createEl('ul', { cls: 'sync-panel-list mod-settings' });
      for (const entry of settings) this.renderEntry(list, entry);
    }
  }

  private renderEntry(list: HTMLElement, entry: QueuedWriteInfo): void {
    const name = baseName(entry.path);
    const row = list.createEl('li', { cls: 'sync-panel-item' });
    row.dataset.state = entry.state;
    row.dataset.path = entry.path;
    const info = row.createDiv('sync-panel-item-info');
    const file = this.host.vault.getAbstractFileByPath(entry.path);
    if (file && 'extension' in file) {
      const link = info.createEl('button', { cls: 'sync-panel-item-name mod-link', text: name, attr: { type: 'button', 'aria-label': t('panel.open-label', { name }) } });
      link.addEventListener('click', () => {
        this.close();
        void this.host.workspace.getLeaf(false).openFile(file as O.TFile);
      });
    } else {
      info.createDiv({ cls: 'sync-panel-item-name', text: name });
    }
    const folder = folderOf(entry.path);
    if (folder) info.createDiv({ cls: 'sync-panel-item-path', text: folder });
    const reason = entry.error ? `${entry.error.code}${entry.error.message ? ` — ${entry.error.message}` : ''}` : '';
    info.createDiv({
      cls: 'sync-panel-item-state',
      text: entry.state === 'failed' ? t('panel.failed', { reason }) : t('panel.pending'),
    });
    info.createDiv({
      cls: 'sync-panel-item-meta',
      text: `${t('panel.queued-at', { time: relativeTime(entry.queuedAt) })} · ${formatSize(entry.size)}`,
    });

    const actions = row.createDiv('sync-panel-item-actions');
    if (entry.state === 'failed') {
      const retry = actions.createEl('button', { cls: 'mod-cta', text: t('panel.retry'), attr: { type: 'button', 'aria-label': t('panel.retry-label', { name }) } });
      retry.addEventListener('click', () => {
        retry.disabled = true;
        void this.adapter.retryFailed(entry.path).catch((error: unknown) => console.error(error));
      });
    }
    const discard = actions.createEl('button', { cls: 'mod-warning', text: t('panel.discard'), attr: { type: 'button', 'aria-label': t('panel.discard-label', { name }) } });
    discard.addEventListener('click', () => void this.discard(entry.path, name));
  }

  private async discard(path: string, name: string): Promise<void> {
    const sure = await confirm(this.app, {
      title: t('discard.title'),
      message: t('discard.message', { name }),
      cta: t('discard.confirm'),
      cancel: t('discard.cancel'),
      warning: true,
    });
    if (!sure) return;
    try {
      await this.adapter.discardQueued(path);
      new Notice(t('discard.done', { name }));
    } catch (error) {
      console.error(error);
    }
    this.status.refresh(true);
    if (this.queueEl.isConnected) this.renderQueue();
  }

  private renderConflicts(): void {
    const el = this.conflictsEl;
    el.empty();
    const conflicts = [...(this.host.vault.recentConflicts ?? [])].reverse();
    if (conflicts.length === 0) return;
    el.createEl('h3', { cls: 'sync-panel-heading', text: t('panel.conflicts-title') });
    el.createDiv({ cls: 'sync-panel-hint', text: t('panel.conflicts-hint') });
    const list = el.createEl('ul', { cls: 'sync-panel-list' });
    for (const conflict of conflicts) {
      const name = baseName(conflict.path);
      const row = list.createEl('li', { cls: 'sync-panel-item' });
      row.dataset.path = conflict.path;
      const info = row.createDiv('sync-panel-item-info');
      info.createDiv({ cls: 'sync-panel-item-name', text: name });
      info.createDiv({ cls: 'sync-panel-item-path', text: baseName(conflict.conflictPath) });
      const actions = row.createDiv('sync-panel-item-actions');
      const open = actions.createEl('button', { text: t('panel.open-both'), attr: { type: 'button', 'aria-label': t('panel.open-both-label', { name }) } });
      open.addEventListener('click', () => {
        this.close();
        void openBoth(this.host, conflict.path, conflict.conflictPath).catch((error: unknown) => console.error(error));
      });
    }
  }

  private renderUpdate(): void {
    const el = this.updateEl;
    el.empty();
    const state = updateState();
    el.createEl('h3', { cls: 'sync-panel-heading', text: t('panel.update-title') });
    const row = el.createDiv('sync-panel-item');
    const info = row.createDiv('sync-panel-item-info');
    const label = info.createDiv({ cls: 'sync-panel-item-name', text: state === 'none' ? t('update.none') : t(state === 'ready' ? 'update.ready' : 'update.elsewhere') });
    const versionEl = info.createDiv('sync-panel-item-meta');
    void servedVersion().then((version) => {
      if (version) versionEl.setText(t('panel.version', { version }));
    });
    const actions = row.createDiv('sync-panel-item-actions');
    if (state === 'none') {
      const check = actions.createEl('button', { text: t('panel.check-update'), attr: { type: 'button' } });
      check.addEventListener('click', () => {
        check.disabled = true;
        check.setText(t('panel.checking'));
        void checkForUpdate().then((found) => {
          if (!found && label.isConnected) this.renderUpdate();
        });
      });
    } else {
      const reload = actions.createEl('button', { cls: 'mod-cta', text: t('update.reload'), attr: { type: 'button' } });
      reload.addEventListener('click', () => {
        reload.disabled = true;
        void this.reloadForUpdate().then((reloading) => {
          if (!reloading) reload.disabled = false;
        });
      });
    }
  }
}
