// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { Events } from '../base/events';
import { notImplemented } from '../not-implemented';

export abstract class WorkspaceItem extends Events implements O.WorkspaceItem {
  abstract parent: O.WorkspaceParent;
  getRoot(): O.WorkspaceItem {
    throw notImplemented('WorkspaceItem.getRoot');
  }
  getContainer(): O.WorkspaceContainer {
    throw notImplemented('WorkspaceItem.getContainer');
  }
}

export abstract class WorkspaceParent extends WorkspaceItem implements O.WorkspaceParent {}

export class WorkspaceSplit extends WorkspaceParent implements O.WorkspaceSplit {
  parent!: O.WorkspaceParent;
}

export class WorkspaceTabs extends WorkspaceParent implements O.WorkspaceTabs {
  parent!: O.WorkspaceSplit;
}

export abstract class WorkspaceContainer extends WorkspaceSplit implements O.WorkspaceContainer {
  abstract win: Window;
  abstract doc: Document;
}

export class WorkspaceRoot extends WorkspaceContainer implements O.WorkspaceRoot {
  win!: Window;
  doc!: Document;
}

export class WorkspaceFloating extends WorkspaceParent implements O.WorkspaceFloating {
  parent!: O.WorkspaceParent;
}

export class WorkspaceWindow extends WorkspaceContainer implements O.WorkspaceWindow {
  win!: Window;
  doc!: Document;
}

export class WorkspaceSidedock extends WorkspaceSplit implements O.WorkspaceSidedock {
  collapsed!: boolean;
  toggle(): void {
    throw notImplemented('WorkspaceSidedock.toggle');
  }
  collapse(): void {
    throw notImplemented('WorkspaceSidedock.collapse');
  }
  expand(): void {
    throw notImplemented('WorkspaceSidedock.expand');
  }
}

export class WorkspaceMobileDrawer extends WorkspaceParent implements O.WorkspaceMobileDrawer {
  parent!: O.WorkspaceParent;
  collapsed!: boolean;
  expand(): void {
    throw notImplemented('WorkspaceMobileDrawer.expand');
  }
  collapse(): void {
    throw notImplemented('WorkspaceMobileDrawer.collapse');
  }
  toggle(): void {
    throw notImplemented('WorkspaceMobileDrawer.toggle');
  }
}
