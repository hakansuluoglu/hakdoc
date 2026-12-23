// Test stand-in for workspace/views.ts (another owner's module, a throwing skeleton in this branch):
// the smallest View → ItemView → FileView → TextFileView chain with the behaviour `MarkdownView`
// builds on. Unit tests swap it in with `vi.mock('../workspace/views', …)`; the browser spec does
// the same at bundle time.
import type * as O from 'obsidian';
import { Component } from '../../base/component';
import { debounce } from '../../base/util';

export abstract class View extends Component {
  app: O.App;
  leaf: O.WorkspaceLeaf;
  containerEl: HTMLElement;
  icon = 'lucide-file';
  navigation = true;
  scope: O.Scope | null = null;

  constructor(leaf: O.WorkspaceLeaf) {
    super();
    this.leaf = leaf;
    this.app = (leaf as unknown as { app: O.App }).app;
    this.containerEl = createDiv({ cls: 'workspace-leaf-content' });
  }
  protected async onOpen(): Promise<void> {}
  protected async onClose(): Promise<void> {}
  abstract getViewType(): string;
  getState(): Record<string, unknown> {
    return {};
  }
  async setState(_state: unknown, _result: O.ViewStateResult): Promise<void> {}
  getEphemeralState(): Record<string, unknown> {
    return {};
  }
  setEphemeralState(_state: unknown): void {}
  getIcon(): string {
    return this.icon;
  }
  onResize(): void {}
  abstract getDisplayText(): string;
  onPaneMenu(): void {}
}

export abstract class ItemView extends View {
  headerEl: HTMLElement;
  titleEl: HTMLElement;
  actionsEl: HTMLElement;
  contentEl: HTMLElement;

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.headerEl = this.containerEl.createDiv({ cls: 'view-header' });
    this.titleEl = this.headerEl.createDiv({ cls: 'view-header-title' });
    this.actionsEl = this.headerEl.createDiv({ cls: 'view-actions' });
    this.contentEl = this.containerEl.createDiv({ cls: 'view-content' });
  }
  addAction(icon: string, title: string, callback: (evt: MouseEvent) => unknown): HTMLElement {
    const el = createEl('button', { cls: 'clickable-icon view-action', attr: { 'aria-label': title, 'data-icon': icon } });
    this.actionsEl.prepend(el);
    el.addEventListener('click', (evt) => void callback(evt));
    return el;
  }
}

export abstract class FileView extends ItemView {
  allowNoFile = false;
  file: O.TFile | null = null;

  getDisplayText(): string {
    return this.file?.basename ?? '';
  }
  getState(): Record<string, unknown> {
    return { file: this.file?.path };
  }
  async setState(state: any, _result: O.ViewStateResult): Promise<void> {
    const path = state?.file;
    if (typeof path == 'string' && path != this.file?.path) {
      const file = this.app.vault.getAbstractFileByPath(path) as O.TFile | null;
      if (file) await this.loadFile(file);
    }
  }
  async loadFile(file: O.TFile): Promise<void> {
    if (this.file) await this.onUnloadFile(this.file);
    this.file = file;
    await this.onLoadFile(file);
  }
  async onLoadFile(_file: O.TFile): Promise<void> {}
  async onUnloadFile(_file: O.TFile): Promise<void> {}
  async onRename(_file: O.TFile): Promise<void> {}
  canAcceptExtension(extension: string): boolean {
    return extension == 'md';
  }
}

export abstract class EditableFileView extends FileView {}

export abstract class TextFileView extends EditableFileView {
  data = '';
  requestSave: () => void;
  /** How often `save` wrote the file (test probe). */
  saves = 0;

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.requestSave = debounce(() => void this.save(), 2000, true);
  }
  async onLoadFile(file: O.TFile): Promise<void> {
    this.data = await this.app.vault.read(file);
    this.setViewData(this.data, true);
  }
  async onUnloadFile(_file: O.TFile): Promise<void> {
    await this.save();
    this.clear();
  }
  async save(_clear?: boolean): Promise<void> {
    if (!this.file) return;
    const data = this.getViewData();
    this.data = data;
    this.saves++;
    await this.app.vault.modify(this.file, data);
  }
  abstract getViewData(): string;
  abstract setViewData(data: string, clear: boolean): void;
  abstract clear(): void;
}

/** A leaf that routes `setViewState` to its view, as the real one does. */
export function createFakeLeaf(app: O.App): O.WorkspaceLeaf & { view: View | null; viewStates: O.ViewState[]; eStates: unknown[] } {
  const leaf = {
    app,
    view: null as View | null,
    viewStates: [] as O.ViewState[],
    eStates: [] as unknown[],
    getViewState(): O.ViewState {
      return { type: leaf.view?.getViewType() ?? 'empty', state: leaf.view?.getState() ?? {} };
    },
    async setViewState(viewState: O.ViewState, eState?: unknown): Promise<void> {
      leaf.viewStates.push(viewState);
      leaf.eStates.push(eState);
      await leaf.view?.setState(viewState.state, { history: false });
      if (eState) leaf.view?.setEphemeralState(eState);
    },
    getEphemeralState(): unknown {
      return leaf.view?.getEphemeralState();
    },
    setEphemeralState(state: unknown): void {
      leaf.view?.setEphemeralState(state);
    },
  };
  return leaf as unknown as O.WorkspaceLeaf & { view: View | null; viewStates: O.ViewState[]; eStates: unknown[] };
}
