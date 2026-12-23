// Test stand-in for markdown/preview-view.ts (another owner's module): a reading view that shows
// the text it was given and implements the mode interface `MarkdownView` drives.
import type * as O from 'obsidian';
import { Component } from '../../base/component';
import type { FoldInfo } from '../internal';

export class MarkdownPreviewView extends Component {
  type: 'preview' = 'preview';
  app: O.App;
  owner: { app: O.App; file: O.TFile | null; contentEl: HTMLElement; onMarkdownScroll?(): void };
  containerEl: HTMLElement;
  rendererEl: HTMLElement;
  headerEl: HTMLElement;
  footerEl: HTMLElement;
  bodyEl: HTMLElement;
  docId = 'fake0000fake0000';
  text = '';
  scroll = 0;
  folds: FoldInfo | null = null;
  ephemeral: unknown[] = [];
  optionUpdates = 0;

  constructor(owner: MarkdownPreviewView['owner']) {
    super();
    this.owner = owner;
    this.app = owner.app;
    this.containerEl = owner.contentEl.createDiv({ cls: 'markdown-reading-view' });
    this.rendererEl = this.containerEl.createDiv({ cls: 'markdown-preview-view markdown-rendered' });
    const sizer = this.rendererEl.createDiv({ cls: 'markdown-preview-sizer markdown-preview-section' });
    this.headerEl = sizer.createDiv({ cls: 'mod-header mod-ui' });
    this.bodyEl = sizer.createDiv({ cls: 'fake-preview-body' });
    this.footerEl = sizer.createDiv({ cls: 'mod-footer mod-ui' });
  }
  get file(): O.TFile | null {
    return this.owner.file;
  }
  get(): string {
    return this.text;
  }
  set(data: string, _clear: boolean): void {
    this.text = data;
    this.bodyEl.setText(data);
  }
  clear(): void {
    this.set('', true);
  }
  rerender(): void {}
  getScroll(): number {
    return this.scroll;
  }
  applyScroll(scroll: number): void {
    this.scroll = scroll;
  }
  show(): void {
    this.containerEl.style.display = '';
  }
  hide(): void {
    this.containerEl.style.display = 'none';
  }
  getFoldInfo(): FoldInfo | null {
    return this.folds;
  }
  applyFoldInfo(info: FoldInfo): void {
    this.folds = info;
  }
  getEphemeralState(state: Record<string, unknown>): Record<string, unknown> {
    state.scroll = this.scroll;
    return state;
  }
  setEphemeralState(state: Record<string, unknown>): void {
    this.ephemeral.push(state);
  }
  updateOptions(): void {
    this.optionUpdates++;
  }
  showSearch(): void {}
}
