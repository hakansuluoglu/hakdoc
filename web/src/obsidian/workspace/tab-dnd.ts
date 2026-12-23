// Dragging tabs: reorder inside a tab row, move to another tab group, or drop on the edge of a pane
// to make a new split there. HTML5 drag and drop on the `draggable` tab headers (DC §3.3); the drop
// position is shown with `.workspace-drop-overlay`.
import type * as O from 'obsidian';
import { Platform } from '../base/platform';
import { itemForEl, WorkspaceTabs } from './items';
import type { WorkspaceLeaf } from './leaf';
import { FileView } from './views';
import type { Workspace } from './workspace';

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

type DropTarget =
  | { kind: 'tab'; tabs: WorkspaceTabs; index: number; box: Box }
  | { kind: 'split'; tabs: WorkspaceTabs; direction: O.SplitDirection; before: boolean; box: Box };

// Share of a pane, from each edge, that means "split here" rather than "add as a tab".
const EDGE_SHARE = 0.25;
const MARKER_WIDTH = 3;

/** Where a drag at (x, y) over `el` would put the tab, or `null` when that is not a drop place. */
export function findDropTarget(el: Element | null, x: number, y: number, dragged: WorkspaceLeaf): DropTarget | null {
  const tabsEl = el?.closest('.workspace-tabs') ?? null;
  const tabs = itemForEl(tabsEl);
  if (!(tabs instanceof WorkspaceTabs)) return null;

  if (el?.closest('.workspace-tab-header-container')) {
    const headers = tabs.children.map((leaf) => leaf.tabHeaderEl.getBoundingClientRect());
    let index = headers.length;
    for (let i = 0; i < headers.length; i++) {
      const rect = headers[i] as DOMRect;
      if (x < rect.left + rect.width / 2) {
        index = i;
        break;
      }
    }
    const strip = tabs.tabHeaderContainerInnerEl.getBoundingClientRect();
    const at = headers[index]?.left ?? headers[headers.length - 1]?.right ?? strip.left;
    return { kind: 'tab', tabs, index, box: { left: at - MARKER_WIDTH / 2, top: strip.top, width: MARKER_WIDTH, height: strip.height } };
  }

  const rect = tabs.tabsContainerEl.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const whole: Box = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  const fromLeft = (x - rect.left) / rect.width;
  const fromTop = (y - rect.top) / rect.height;
  const edges: Array<[number, O.SplitDirection, boolean, Box]> = [
    [fromLeft, 'vertical', true, { ...whole, width: rect.width / 2 }],
    [1 - fromLeft, 'vertical', false, { ...whole, left: rect.left + rect.width / 2, width: rect.width / 2 }],
    [fromTop, 'horizontal', true, { ...whole, height: rect.height / 2 }],
    [1 - fromTop, 'horizontal', false, { ...whole, top: rect.top + rect.height / 2, height: rect.height / 2 }],
  ];
  edges.sort((a, b) => a[0] - b[0]);
  const nearest = edges[0];
  const alone = dragged.parent === tabs && tabs.children.length === 1;
  if (nearest && nearest[0] < EDGE_SHARE && Platform.canSplit) {
    // Splitting a pane off its own only tab would change nothing.
    if (alone) return null;
    return { kind: 'split', tabs, direction: nearest[1], before: nearest[2], box: nearest[3] };
  }
  if (dragged.parent === tabs) return null;
  return { kind: 'tab', tabs, index: tabs.children.length, box: whole };
}

export function installTabDragAndDrop(workspace: Workspace): void {
  const el = workspace.containerEl;
  let dragged: WorkspaceLeaf | null = null;
  let target: DropTarget | null = null;
  let overlayEl: HTMLElement | null = null;

  const hideOverlay = (): void => {
    overlayEl?.detach();
    overlayEl = null;
  };

  const showOverlay = (box: Box): void => {
    if (!overlayEl) overlayEl = el.ownerDocument.body.createDiv('workspace-drop-overlay');
    // Geometry is function, not looks: the stylesheet only paints the box.
    const style = overlayEl.style;
    style.position = 'fixed';
    style.pointerEvents = 'none';
    style.left = `${box.left}px`;
    style.top = `${box.top}px`;
    style.width = `${box.width}px`;
    style.height = `${box.height}px`;
  };

  const finish = (): void => {
    hideOverlay();
    dragged?.tabHeaderEl.removeClass('is-being-dragged');
    dragged = null;
    target = null;
    el.ownerDocument.body.removeClass('is-grabbing');
  };

  el.addEventListener('dragstart', (evt) => {
    const header = (evt.target as Element | null)?.closest?.('.workspace-tab-header') ?? null;
    if (!header || header.getAttribute('draggable') !== 'true') return;
    const leaf = itemForEl(header) as WorkspaceLeaf | null;
    if (!leaf || leaf.type !== 'leaf') return;
    dragged = leaf;
    header.addClass('is-being-dragged');
    el.ownerDocument.body.addClass('is-grabbing');
    const transfer = evt.dataTransfer;
    if (transfer) {
      transfer.effectAllowed = 'move';
      transfer.setData('text/plain', leaf.getDisplayText());
    }
    // A file tab is also a file drag: an editor or the file explorer can take the drop.
    const view: unknown = leaf.view;
    const dragManager = workspace.app.dragManager;
    if (view instanceof FileView && view.file && dragManager) {
      try {
        dragManager.onDragStart(evt, { type: 'file', file: view.file });
      } catch (error) {
        console.error(error);
      }
    }
  });

  el.addEventListener('dragover', (evt) => {
    if (!dragged) return;
    target = findDropTarget(evt.target as Element | null, evt.clientX, evt.clientY, dragged);
    if (!target) {
      hideOverlay();
      return;
    }
    evt.preventDefault();
    if (evt.dataTransfer) evt.dataTransfer.dropEffect = 'move';
    showOverlay(target.box);
  });

  el.addEventListener('dragleave', (evt) => {
    if (dragged && !el.contains(evt.relatedTarget as Node | null)) hideOverlay();
  });

  el.addEventListener('drop', (evt) => {
    if (!dragged) return;
    const leaf = dragged;
    const drop = target ?? findDropTarget(evt.target as Element | null, evt.clientX, evt.clientY, leaf);
    finish();
    if (!drop) return;
    evt.preventDefault();
    if (drop.kind === 'tab') workspace.moveLeaf(leaf, drop.tabs, drop.index);
    else workspace.moveLeafToSplit(leaf, drop.tabs, drop.direction, drop.before);
  });

  el.addEventListener('dragend', finish);
}
