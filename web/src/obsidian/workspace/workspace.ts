// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { Events } from '../base/events';
import { notImplemented } from '../not-implemented';

export class Workspace extends Events implements O.Workspace {
  leftSplit!: O.WorkspaceSidedock | O.WorkspaceMobileDrawer;
  rightSplit!: O.WorkspaceSidedock | O.WorkspaceMobileDrawer;
  leftRibbon!: O.WorkspaceRibbon;
  rightRibbon!: O.WorkspaceRibbon;
  rootSplit!: O.WorkspaceRoot;
  activeLeaf!: O.WorkspaceLeaf | null;
  containerEl!: HTMLElement;
  layoutReady!: boolean;
  requestSaveLayout!: O.Debouncer<[], Promise<void>>;
  activeEditor!: O.MarkdownFileInfo | null;
  onLayoutReady(callback: () => any): void {
    throw notImplemented('Workspace.onLayoutReady');
  }
  changeLayout(workspace: any): Promise<void> {
    throw notImplemented('Workspace.changeLayout');
  }
  getLayout(): Record<string, unknown> {
    throw notImplemented('Workspace.getLayout');
  }
  createLeafInParent(parent: O.WorkspaceSplit, index: number): O.WorkspaceLeaf {
    throw notImplemented('Workspace.createLeafInParent');
  }
  createLeafBySplit(leaf: O.WorkspaceLeaf, direction?: O.SplitDirection, before?: boolean): O.WorkspaceLeaf {
    throw notImplemented('Workspace.createLeafBySplit');
  }
  splitActiveLeaf(direction?: O.SplitDirection): O.WorkspaceLeaf {
    throw notImplemented('Workspace.splitActiveLeaf');
  }
  duplicateLeaf(leaf: O.WorkspaceLeaf, direction?: O.SplitDirection): Promise<O.WorkspaceLeaf>;
  duplicateLeaf(leaf: O.WorkspaceLeaf, leafType: O.PaneType | boolean, direction?: O.SplitDirection): Promise<O.WorkspaceLeaf>;
  duplicateLeaf(...args: any[]): any {
    throw notImplemented('Workspace.duplicateLeaf');
  }
  getUnpinnedLeaf(): O.WorkspaceLeaf {
    throw notImplemented('Workspace.getUnpinnedLeaf');
  }
  getLeaf(newLeaf?: 'split', direction?: O.SplitDirection): O.WorkspaceLeaf;
  getLeaf(newLeaf?: O.PaneType | boolean): O.WorkspaceLeaf;
  getLeaf(...args: any[]): any {
    throw notImplemented('Workspace.getLeaf');
  }
  moveLeafToPopout(leaf: O.WorkspaceLeaf, data?: O.WorkspaceWindowInitData): O.WorkspaceWindow {
    throw notImplemented('Workspace.moveLeafToPopout');
  }
  openPopoutLeaf(data?: O.WorkspaceWindowInitData): O.WorkspaceLeaf {
    throw notImplemented('Workspace.openPopoutLeaf');
  }
  openLinkText(linktext: string, sourcePath: string, newLeaf?: O.PaneType | boolean, openViewState?: O.OpenViewState): Promise<void> {
    throw notImplemented('Workspace.openLinkText');
  }
  setActiveLeaf(leaf: O.WorkspaceLeaf, params?: { focus?: boolean; }): void;
  setActiveLeaf(leaf: O.WorkspaceLeaf, pushHistory: boolean, focus: boolean): void;
  setActiveLeaf(...args: any[]): any {
    throw notImplemented('Workspace.setActiveLeaf');
  }
  getLeafById(id: string): O.WorkspaceLeaf | null {
    throw notImplemented('Workspace.getLeafById');
  }
  getGroupLeaves(group: string): O.WorkspaceLeaf[] {
    throw notImplemented('Workspace.getGroupLeaves');
  }
  getMostRecentLeaf(root?: O.WorkspaceParent): O.WorkspaceLeaf | null {
    throw notImplemented('Workspace.getMostRecentLeaf');
  }
  getLeftLeaf(split: boolean): O.WorkspaceLeaf | null {
    throw notImplemented('Workspace.getLeftLeaf');
  }
  getRightLeaf(split: boolean): O.WorkspaceLeaf | null {
    throw notImplemented('Workspace.getRightLeaf');
  }
  ensureSideLeaf(type: string, side: O.Side, options?: { active?: boolean; split?: boolean; reveal?: boolean; state?: any; }): Promise<O.WorkspaceLeaf> {
    throw notImplemented('Workspace.ensureSideLeaf');
  }
  getActiveViewOfType<T extends O.View>(type: O.Constructor<T>): T | null {
    throw notImplemented('Workspace.getActiveViewOfType');
  }
  getActiveFile(): O.TFile | null {
    throw notImplemented('Workspace.getActiveFile');
  }
  iterateRootLeaves(callback: (leaf: O.WorkspaceLeaf) => any): void {
    throw notImplemented('Workspace.iterateRootLeaves');
  }
  iterateAllLeaves(callback: (leaf: O.WorkspaceLeaf) => any): void {
    throw notImplemented('Workspace.iterateAllLeaves');
  }
  getLeavesOfType(viewType: string): O.WorkspaceLeaf[] {
    throw notImplemented('Workspace.getLeavesOfType');
  }
  detachLeavesOfType(viewType: string): void {
    throw notImplemented('Workspace.detachLeavesOfType');
  }
  revealLeaf(leaf: O.WorkspaceLeaf): Promise<void> {
    throw notImplemented('Workspace.revealLeaf');
  }
  getLastOpenFiles(): string[] {
    throw notImplemented('Workspace.getLastOpenFiles');
  }
  updateOptions(): void {
    throw notImplemented('Workspace.updateOptions');
  }
  handleLinkContextMenu(menu: O.Menu, linktext: string, sourcePath: string, leaf?: O.WorkspaceLeaf): boolean {
    throw notImplemented('Workspace.handleLinkContextMenu');
  }
  on(name: 'quick-preview', callback: (file: O.TFile, data: string) => any, ctx?: any): O.EventRef;
  on(name: 'resize', callback: () => any, ctx?: any): O.EventRef;
  on(name: 'active-leaf-change', callback: (leaf: O.WorkspaceLeaf | null) => any, ctx?: any): O.EventRef;
  on(name: 'file-open', callback: (file: O.TFile | null) => any, ctx?: any): O.EventRef;
  on(name: 'layout-change', callback: () => any, ctx?: any): O.EventRef;
  on(name: 'window-open', callback: (win: O.WorkspaceWindow, window: Window) => any, ctx?: any): O.EventRef;
  on(name: 'window-close', callback: (win: O.WorkspaceWindow, window: Window) => any, ctx?: any): O.EventRef;
  on(name: 'css-change', callback: () => any, ctx?: any): O.EventRef;
  on(name: 'file-menu', callback: (menu: O.Menu, file: O.TAbstractFile, source: string, leaf?: O.WorkspaceLeaf) => any, ctx?: any): O.EventRef;
  on(name: 'files-menu', callback: (menu: O.Menu, files: O.TAbstractFile[], source: string, leaf?: O.WorkspaceLeaf) => any, ctx?: any): O.EventRef;
  on(name: 'url-menu', callback: (menu: O.Menu, url: string) => any, ctx?: any): O.EventRef;
  on(name: 'editor-menu', callback: (menu: O.Menu, editor: O.Editor, info: O.MarkdownView | O.MarkdownFileInfo) => any, ctx?: any): O.EventRef;
  on(name: 'editor-change', callback: (editor: O.Editor, info: O.MarkdownView | O.MarkdownFileInfo) => any, ctx?: any): O.EventRef;
  on(name: 'property-menu', callback: (menu: O.Menu, properties: string[], source: string) => any, ctx?: any): O.EventRef;
  on(name: 'editor-paste', callback: (evt: ClipboardEvent, editor: O.Editor, info: O.MarkdownView | O.MarkdownFileInfo) => any, ctx?: any): O.EventRef;
  on(name: 'editor-drop', callback: (evt: DragEvent, editor: O.Editor, info: O.MarkdownView | O.MarkdownFileInfo) => any, ctx?: any): O.EventRef;
  on(name: 'quit', callback: (tasks: O.Tasks) => any, ctx?: any): O.EventRef;
  on(...args: any[]): any {
    throw notImplemented('Workspace.on');
  }
}
