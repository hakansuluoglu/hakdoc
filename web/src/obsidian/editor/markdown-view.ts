// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { TextFileView } from '../workspace/views';
import { notImplemented } from '../not-implemented';

export class MarkdownView extends TextFileView implements Pick<O.MarkdownView, keyof O.MarkdownView> {
  editor!: O.Editor;
  previewMode!: O.MarkdownPreviewView;
  currentMode!: O.MarkdownSubView;
  hoverPopover!: O.HoverPopover | null;
  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
  }
  getViewType(): string {
    throw notImplemented('MarkdownView.getViewType');
  }
  getMode(): O.MarkdownViewModeType {
    throw notImplemented('MarkdownView.getMode');
  }
  getViewData(): string {
    throw notImplemented('MarkdownView.getViewData');
  }
  clear(): void {
    throw notImplemented('MarkdownView.clear');
  }
  setViewData(data: string, clear: boolean): void {
    throw notImplemented('MarkdownView.setViewData');
  }
  showSearch(replace?: boolean): void {
    throw notImplemented('MarkdownView.showSearch');
  }
}

export class MarkdownEditView implements O.MarkdownEditView {
  app!: O.App;
  hoverPopover!: O.HoverPopover;
  constructor(view: O.MarkdownView) {}
  clear(): void {
    throw notImplemented('MarkdownEditView.clear');
  }
  get(): string {
    throw notImplemented('MarkdownEditView.get');
  }
  set(data: string, clear: boolean): void {
    throw notImplemented('MarkdownEditView.set');
  }
  get file(): O.TFile {
    throw notImplemented('MarkdownEditView.file');
  }
  getSelection(): string {
    throw notImplemented('MarkdownEditView.getSelection');
  }
  getScroll(): number {
    throw notImplemented('MarkdownEditView.getScroll');
  }
  applyScroll(scroll: number): void {
    throw notImplemented('MarkdownEditView.applyScroll');
  }
}
