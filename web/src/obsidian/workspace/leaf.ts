// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { WorkspaceItem } from './items';
import { notImplemented } from '../not-implemented';

export class WorkspaceLeaf extends WorkspaceItem implements O.WorkspaceLeaf {
  parent!: O.WorkspaceTabs | O.WorkspaceMobileDrawer;
  view!: O.View;
  hoverPopover!: O.HoverPopover | null;
  openFile(file: O.TFile, openState?: O.OpenViewState): Promise<void> {
    throw notImplemented('WorkspaceLeaf.openFile');
  }
  open(view: O.View): Promise<O.View> {
    throw notImplemented('WorkspaceLeaf.open');
  }
  getViewState(): O.ViewState {
    throw notImplemented('WorkspaceLeaf.getViewState');
  }
  setViewState(viewState: O.ViewState, eState?: any): Promise<void> {
    throw notImplemented('WorkspaceLeaf.setViewState');
  }
  get isDeferred(): boolean {
    throw notImplemented('WorkspaceLeaf.isDeferred');
  }
  loadIfDeferred(): Promise<void> {
    throw notImplemented('WorkspaceLeaf.loadIfDeferred');
  }
  getEphemeralState(): any {
    throw notImplemented('WorkspaceLeaf.getEphemeralState');
  }
  setEphemeralState(state: any): void {
    throw notImplemented('WorkspaceLeaf.setEphemeralState');
  }
  togglePinned(): void {
    throw notImplemented('WorkspaceLeaf.togglePinned');
  }
  setPinned(pinned: boolean): void {
    throw notImplemented('WorkspaceLeaf.setPinned');
  }
  setGroupMember(other: O.WorkspaceLeaf): void {
    throw notImplemented('WorkspaceLeaf.setGroupMember');
  }
  setGroup(group: string): void {
    throw notImplemented('WorkspaceLeaf.setGroup');
  }
  detach(): void {
    throw notImplemented('WorkspaceLeaf.detach');
  }
  getIcon(): O.IconName {
    throw notImplemented('WorkspaceLeaf.getIcon');
  }
  getDisplayText(): string {
    throw notImplemented('WorkspaceLeaf.getDisplayText');
  }
  onResize(): void {
    throw notImplemented('WorkspaceLeaf.onResize');
  }
  on(name: 'pinned-change', callback: (pinned: boolean) => any, ctx?: any): O.EventRef;
  on(name: 'group-change', callback: (group: string) => any, ctx?: any): O.EventRef;
  on(...args: any[]): any {
    throw notImplemented('WorkspaceLeaf.on');
  }
}
