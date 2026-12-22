// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { Component } from '../base/component';
import { notImplemented } from '../not-implemented';

export abstract class View extends Component implements Pick<O.View, keyof O.View> {
  app!: O.App;
  icon!: O.IconName;
  navigation!: boolean;
  leaf!: O.WorkspaceLeaf;
  containerEl!: HTMLElement;
  scope!: O.Scope | null;
  constructor(leaf: O.WorkspaceLeaf) {
    super();
  }
  protected onOpen(): Promise<void> {
    throw notImplemented('View.onOpen');
  }
  protected onClose(): Promise<void> {
    throw notImplemented('View.onClose');
  }
  abstract getViewType(): string;
  getState(): Record<string, unknown> {
    throw notImplemented('View.getState');
  }
  setState(state: unknown, result: O.ViewStateResult): Promise<void> {
    throw notImplemented('View.setState');
  }
  getEphemeralState(): Record<string, unknown> {
    throw notImplemented('View.getEphemeralState');
  }
  setEphemeralState(state: unknown): void {
    throw notImplemented('View.setEphemeralState');
  }
  getIcon(): O.IconName {
    throw notImplemented('View.getIcon');
  }
  onResize(): void {
    throw notImplemented('View.onResize');
  }
  abstract getDisplayText(): string;
  onPaneMenu(menu: O.Menu, source: 'more-options' | 'tab-header' | string): void {
    throw notImplemented('View.onPaneMenu');
  }
}

export abstract class ItemView extends View implements Pick<O.ItemView, keyof O.ItemView> {
  contentEl!: HTMLElement;
  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
  }
  addAction(icon: O.IconName, title: string, callback: (evt: MouseEvent) => any): HTMLElement {
    throw notImplemented('ItemView.addAction');
  }
}

export abstract class FileView extends ItemView implements Pick<O.FileView, keyof O.FileView> {
  allowNoFile!: boolean;
  file!: O.TFile | null;
  declare navigation: boolean;
  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
  }
  getDisplayText(): string {
    throw notImplemented('FileView.getDisplayText');
  }
  onload(): void {
    throw notImplemented('FileView.onload');
  }
  getState(): Record<string, unknown> {
    throw notImplemented('FileView.getState');
  }
  setState(state: any, result: O.ViewStateResult): Promise<void> {
    throw notImplemented('FileView.setState');
  }
  onLoadFile(file: O.TFile): Promise<void> {
    throw notImplemented('FileView.onLoadFile');
  }
  onUnloadFile(file: O.TFile): Promise<void> {
    throw notImplemented('FileView.onUnloadFile');
  }
  onRename(file: O.TFile): Promise<void> {
    throw notImplemented('FileView.onRename');
  }
  canAcceptExtension(extension: string): boolean {
    throw notImplemented('FileView.canAcceptExtension');
  }
}

export abstract class EditableFileView extends FileView implements Pick<O.EditableFileView, keyof O.EditableFileView> {}

export abstract class TextFileView extends EditableFileView implements Pick<O.TextFileView, keyof O.TextFileView> {
  data!: string;
  requestSave!: () => void;
  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
  }
  onUnloadFile(file: O.TFile): Promise<void> {
    throw notImplemented('TextFileView.onUnloadFile');
  }
  onLoadFile(file: O.TFile): Promise<void> {
    throw notImplemented('TextFileView.onLoadFile');
  }
  save(clear?: boolean): Promise<void> {
    throw notImplemented('TextFileView.save');
  }
  abstract getViewData(): string;
  abstract setViewData(data: string, clear: boolean): void;
  abstract clear(): void;
}
