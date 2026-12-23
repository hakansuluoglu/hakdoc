// The snapshot browser: notes with snapshots, the snapshots of one note, and what the note looked
// like in one of them. Three columns on wide screens, one step at a time on the phone.
import { Modal, moment, Notice, prepareSimpleSearch, SearchComponent, setIcon, TFile, ToggleComponent } from '@obsidian';
import type * as O from 'obsidian';
import { diffLines } from 'diff';
import type { FileRecoveryPlugin } from './index';
import type { Snapshot, SnapshotFile, SnapshotStore } from './store';
import { plural, t } from './strings';

type Step = 'files' | 'versions' | 'preview';

let labelIds = 0;

/** Lists longer than this are cut, with a hint to search. */
const MAX_FILES = 300;
/** Comparing two texts line by line gets slow far beyond this size. */
const MAX_DIFF_CHARS = 400_000;

function when(ts: number): string {
  return moment(ts).calendar(null, { sameElse: 'll [at] LT' });
}

function baseName(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

function folderOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

export class RecoveryModal extends Modal {
  private readonly plugin: FileRecoveryPlugin;
  private readonly store: SnapshotStore;
  private readonly initialPath: string | null;
  private files: SnapshotFile[] = [];
  private query = '';
  private selectedPath: string | null = null;
  private versions: Snapshot[] = [];
  private selected: Snapshot | null = null;
  /** The note's text now, `null` when the note does not exist. */
  private current: string | null = null;
  private showChanges = false;
  /** Bumped per load, so an answer for an earlier selection is dropped. */
  private loadId = 0;

  private eventRefs: O.EventRef[] = [];

  private rootEl!: HTMLElement;
  private fileListEl!: HTMLElement;
  private versionsHeaderEl!: HTMLElement;
  private versionsLabelEl!: HTMLElement;
  private versionListEl!: HTMLElement;
  private previewHeaderEl!: HTMLElement;
  private toolbarEl!: HTMLElement;
  private textEl!: HTMLElement;

  constructor(app: O.App, plugin: FileRecoveryPlugin, store: SnapshotStore, initialPath?: string) {
    super(app);
    this.plugin = plugin;
    this.store = store;
    this.initialPath = initialPath ?? null;
  }

  onOpen(): void {
    this.modalEl.addClasses(['mod-lg', 'mod-file-recovery']);
    this.setTitle(t('modal.title'));
    this.rootEl = this.contentEl.createDiv('file-recovery');

    const filesPane = this.rootEl.createDiv('file-recovery-pane mod-files');
    const search = new SearchComponent(filesPane);
    search.setPlaceholder(t('modal.search'));
    search.inputEl.setAttribute('dir', 'auto');
    search.onChange((value) => {
      this.query = value;
      this.renderFiles();
    });
    // Named through `aria-labelledby`: the app shows every `aria-label` as a tooltip on hover.
    const filesLabelEl = filesPane.createSpan({ cls: 'file-recovery-label', text: t('modal.files') });
    filesLabelEl.id = `file-recovery-files-${++labelIds}`;
    this.fileListEl = filesPane.createDiv({ cls: 'file-recovery-list', attr: { role: 'group', 'aria-labelledby': filesLabelEl.id } });

    const versionsPane = this.rootEl.createDiv('file-recovery-pane mod-versions');
    this.versionsHeaderEl = versionsPane.createDiv('file-recovery-pane-header');
    const versionsLabelEl = versionsPane.createSpan({ cls: 'file-recovery-label' });
    versionsLabelEl.id = `file-recovery-versions-${labelIds}`;
    this.versionsLabelEl = versionsLabelEl;
    this.versionListEl = versionsPane.createDiv({ cls: 'file-recovery-list', attr: { role: 'group', 'aria-labelledby': versionsLabelEl.id } });

    const previewPane = this.rootEl.createDiv('file-recovery-pane mod-preview');
    this.previewHeaderEl = previewPane.createDiv('file-recovery-pane-header');
    this.toolbarEl = previewPane.createDiv('file-recovery-toolbar');
    this.textEl = previewPane.createDiv({ cls: 'file-recovery-text', attr: { tabindex: '0', dir: 'auto' } });

    for (const listEl of [this.fileListEl, this.versionListEl]) listEl.addEventListener('keydown', (evt) => this.onListKey(evt));
    // Which notes still exist can change while the dialog is open (another device, the agent).
    const refresh = (): void => this.renderFiles();
    const vault = this.app.vault;
    this.eventRefs = [vault.on('create', refresh), vault.on('delete', refresh), vault.on('rename', refresh)];
    this.setStep('files');
    this.renderVersions();
    this.renderPreview();
    void this.loadFiles();
  }

  onClose(): void {
    for (const ref of this.eventRefs) this.app.vault.offref(ref);
    this.eventRefs = [];
    this.loadId += 1;
    this.contentEl.empty();
  }

  /** On the phone the back gesture walks the steps before it closes the dialog. */
  onHistoryBack(): void {
    const step = this.rootEl?.getAttribute('data-step') as Step | null;
    if (step === 'preview') this.setStep('versions');
    else if (step === 'versions' && !this.initialPath) this.setStep('files');
    else this.close();
  }

  private setStep(step: Step): void {
    this.rootEl.setAttribute('data-step', step);
  }

  private fail(error: unknown): void {
    console.error(error);
    new Notice(t('modal.loadFailed', { reason: error instanceof Error ? error.message : String(error) }));
  }

  private async loadFiles(): Promise<void> {
    try {
      this.files = await this.store.files();
    } catch (error) {
      this.fail(error);
      this.files = [];
    }
    this.renderFiles();
    if (this.initialPath) await this.selectFile(this.initialPath);
  }

  private renderFiles(): void {
    const listEl = this.fileListEl;
    listEl.empty();
    if (this.files.length === 0) {
      const emptyEl = listEl.createDiv('file-recovery-empty');
      emptyEl.createDiv({ cls: 'file-recovery-empty-title', text: t('modal.empty.title') });
      emptyEl.createDiv({ text: t('modal.empty.text') });
      return;
    }
    const search = this.query.trim() === '' ? null : prepareSimpleSearch(this.query);
    const matches = search ? this.files.filter((file) => search(file.path)) : this.files;
    if (matches.length === 0) {
      listEl.createDiv({ cls: 'file-recovery-empty', text: t('modal.noMatch') });
      return;
    }
    for (const file of matches.slice(0, MAX_FILES)) {
      const exists = this.app.vault.getAbstractFileByPath(file.path) instanceof TFile;
      const itemEl = listEl.createEl('button', { cls: 'file-recovery-item', attr: { type: 'button' } });
      itemEl.toggleClass('is-active', file.path === this.selectedPath);
      if (file.path === this.selectedPath) itemEl.setAttribute('aria-current', 'true');
      const titleEl = itemEl.createDiv({ cls: 'file-recovery-item-title', attr: { dir: 'auto' } });
      titleEl.createSpan({ text: baseName(file.path) });
      if (!exists) titleEl.createSpan({ cls: 'file-recovery-flair', text: t('modal.deleted') });
      const folder = folderOf(file.path);
      const note = [folder, plural('count', file.count), when(file.latest)].filter((part) => part !== '').join(' · ');
      itemEl.createDiv({ cls: 'file-recovery-item-note', text: note, attr: { dir: 'auto' } });
      itemEl.addEventListener('click', () => void this.selectFile(file.path));
    }
    if (matches.length > MAX_FILES) listEl.createDiv({ cls: 'file-recovery-empty', text: t('modal.more', { count: MAX_FILES }) });
  }

  private async selectFile(path: string): Promise<void> {
    const id = ++this.loadId;
    this.selectedPath = path;
    this.selected = null;
    this.versions = [];
    this.renderFiles();
    let versions: Snapshot[] = [];
    let current: string | null = null;
    try {
      versions = await this.store.list(path);
      const file = this.app.vault.getAbstractFileByPath(path);
      current = file instanceof TFile ? await this.app.vault.cachedRead(file) : null;
    } catch (error) {
      this.fail(error);
    }
    if (id !== this.loadId) return;
    this.versions = versions;
    this.current = current;
    this.renderVersions();
    this.renderPreview();
    this.setStep('versions');
    // Wide screens show the newest snapshot at once; the phone waits for a tap.
    if (versions[0] && !document.body.hasClass('is-phone')) this.selectVersion(versions[0], false);
  }

  private backButton(parent: HTMLElement, to: Step): void {
    const buttonEl = parent.createEl('button', { cls: 'clickable-icon file-recovery-back', attr: { type: 'button', 'aria-label': t('modal.back') } });
    setIcon(buttonEl, 'lucide-chevron-left');
    buttonEl.addEventListener('click', () => this.setStep(to));
  }

  private renderVersions(): void {
    this.versionsHeaderEl.empty();
    this.versionListEl.empty();
    if (!this.selectedPath) {
      this.versionListEl.createDiv({ cls: 'file-recovery-empty', text: t('modal.pickFile') });
      return;
    }
    const name = baseName(this.selectedPath);
    this.backButton(this.versionsHeaderEl, 'files');
    this.versionsHeaderEl.createDiv({ cls: 'file-recovery-pane-title', text: name, attr: { dir: 'auto' } });
    this.versionsLabelEl.setText(t('modal.versions', { name }));
    for (const version of this.versions) {
      const itemEl = this.versionListEl.createEl('button', { cls: 'file-recovery-item', attr: { type: 'button' } });
      itemEl.toggleClass('is-active', version === this.selected);
      if (version === this.selected) itemEl.setAttribute('aria-current', 'true');
      itemEl.createDiv({ cls: 'file-recovery-item-title', text: when(version.ts) });
      const same = this.current !== null && version.data === this.current;
      itemEl.createDiv({ cls: 'file-recovery-item-note', text: same ? t('modal.current') : plural('chars', version.data.length) });
      itemEl.addEventListener('click', () => this.selectVersion(version, true));
    }
  }

  private selectVersion(version: Snapshot, step: boolean): void {
    this.selected = version;
    this.renderVersions();
    this.renderPreview();
    if (step) this.setStep('preview');
  }

  private renderPreview(): void {
    this.previewHeaderEl.empty();
    this.toolbarEl.empty();
    this.textEl.empty();
    const version = this.selected;
    this.toolbarEl.toggle(!!version);
    if (!version) {
      this.textEl.createDiv({ cls: 'file-recovery-empty', text: t(this.selectedPath ? 'modal.pickVersion' : 'modal.pickFile') });
      return;
    }
    this.backButton(this.previewHeaderEl, 'versions');
    this.previewHeaderEl.createDiv({ cls: 'file-recovery-pane-title', text: when(version.ts) });

    const exists = this.current !== null;
    const same = exists && this.current === version.data;
    const labelEl = this.toolbarEl.createEl('label', { cls: 'file-recovery-toggle' });
    const toggle = new ToggleComponent(labelEl);
    toggle.toggleEl.setAttribute('aria-label', t('modal.showChanges.desc'));
    toggle.setValue(this.showChanges && exists).setDisabled(!exists);
    toggle.onChange((value) => {
      this.showChanges = value;
      this.renderText(version);
    });
    labelEl.createSpan({ text: t('modal.showChanges') });
    const actionsEl = this.toolbarEl.createDiv('file-recovery-actions');
    const copyEl = actionsEl.createEl('button', { text: t('modal.copy'), attr: { type: 'button' } });
    copyEl.addEventListener('click', () => {
      navigator.clipboard?.writeText(version.data).then(
        () => new Notice(t('modal.copied')),
        () => new Notice(t('modal.copyFailed')),
      );
    });
    const restoreEl = actionsEl.createEl('button', { cls: 'mod-cta', text: t('modal.restore'), attr: { type: 'button' } });
    restoreEl.disabled = same;
    restoreEl.addEventListener('click', () => void this.restore(version));
    this.renderText(version);
  }

  private renderText(version: Snapshot): void {
    const el = this.textEl;
    el.empty();
    el.removeClass('mod-diff');
    if (this.current === null) el.createDiv({ cls: 'file-recovery-hint', text: t('modal.missing') });
    if (!this.showChanges || this.current === null) {
      el.createEl('pre', { cls: 'file-recovery-plain', text: version.data });
      return;
    }
    if (this.current === version.data) {
      el.createDiv({ cls: 'file-recovery-hint', text: t('modal.noChanges') });
      el.createEl('pre', { cls: 'file-recovery-plain', text: version.data });
      return;
    }
    if (this.current.length + version.data.length > MAX_DIFF_CHARS) {
      el.createDiv({ cls: 'file-recovery-hint', text: t('modal.tooLarge') });
      el.createEl('pre', { cls: 'file-recovery-plain', text: version.data });
      return;
    }
    // From the note as it is now to the snapshot: what restoring would take out and put back.
    el.addClass('mod-diff');
    for (const part of diffLines(this.current, version.data)) {
      const cls = part.added ? 'mod-added' : part.removed ? 'mod-removed' : 'mod-same';
      const marker = part.added ? '+' : part.removed ? '−' : ' ';
      for (const line of part.value.replace(/\n$/, '').split('\n')) {
        const lineEl = el.createDiv({ cls: `file-recovery-line ${cls}` });
        lineEl.createSpan({ cls: 'file-recovery-line-marker', text: marker, attr: { 'aria-hidden': 'true' } });
        lineEl.createSpan({ cls: 'file-recovery-line-text', text: line === '' ? '​' : line });
      }
    }
  }

  private async restore(version: Snapshot): Promise<void> {
    const name = baseName(version.path);
    try {
      await this.plugin.restore(version.path, version.data);
    } catch (error) {
      console.error(error);
      new Notice(t('modal.restoreFailed', { name, reason: error instanceof Error ? error.message : String(error) }));
      return;
    }
    new Notice(t('modal.restored', { name, time: when(version.ts) }));
    this.close();
  }

  /** Arrow keys walk a list; Home and End jump to its ends. */
  private onListKey(evt: KeyboardEvent): void {
    const listEl = evt.currentTarget as HTMLElement;
    const items = Array.from(listEl.querySelectorAll<HTMLElement>('.file-recovery-item'));
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (index === -1) return;
    let next = index;
    if (evt.key === 'ArrowDown') next = Math.min(items.length - 1, index + 1);
    else if (evt.key === 'ArrowUp') next = Math.max(0, index - 1);
    else if (evt.key === 'Home') next = 0;
    else if (evt.key === 'End') next = items.length - 1;
    else return;
    evt.preventDefault();
    items[next]?.focus();
  }
}
