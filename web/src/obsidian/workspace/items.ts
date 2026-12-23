// The workspace item tree: splits, tab groups, the root, and the two drawers. HakDoc always presents
// the mobile profile, so the sidebars are `WorkspaceMobileDrawer`s on every device and the DOM follows
// design/compat/dom-and-css.md §9 (with §3.3 for the tab rows a tablet shows). The node shapes written
// by `serialize()` are those of vault-format §1.6.
import type * as O from 'obsidian';
import { Events } from '../base/events';
import { Platform } from '../base/platform';
import { setIcon } from '../icons/icons';
import { Menu } from '../ui/menu';
import type { WorkspaceLeaf } from './leaf';
import { makeClickable } from './ribbon';
import { t } from './strings';
import type { Workspace } from './workspace';

/** 16 lower-case hex characters, the id form of the layout file. */
export function generateId(): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  let id = '';
  for (const byte of bytes) id += byte.toString(16).padStart(2, '0');
  return id;
}

const itemByEl = new WeakMap<Element, WorkspaceItem>();

/** The item an element belongs to: its container, or for a leaf also its tab header. */
export function itemForEl(el: Element | null): WorkspaceItem | null {
  return el ? (itemByEl.get(el) ?? null) : null;
}

/** Registers an extra element (a leaf's tab header) for {@link itemForEl}. */
export function bindItemEl(el: Element, item: WorkspaceItem): void {
  itemByEl.set(el, item);
}

/** A node of the layout file. */
export type LayoutNode = Record<string, unknown> & { id?: string; type?: string };

const MIN_PANE_PX = 120;
const DRAWER_MIN_PX = 200;
const DRAWER_MAX_PX = 700;
// How long a closing drawer stays rendered so the stylesheet can slide it out.
const DRAWER_HIDE_DELAY_MS = 250;

export abstract class WorkspaceItem extends Events implements O.WorkspaceItem {
  abstract parent: WorkspaceParent;
  /** 16 hex characters; the node id in the layout file. */
  id: string;
  /** Node type in the layout file: `split`, `tabs`, `leaf`, `mobile-drawer`, `floating`, `window`. */
  type: string;
  workspace: Workspace;
  app: O.App;
  containerEl: HTMLElement;
  resizeHandleEl: HTMLElement;
  /** Share of the parent split in percent; `null` when never set. */
  dimension: number | null;

  constructor(workspace: Workspace, id?: string) {
    super();
    this.workspace = workspace;
    this.app = workspace?.app;
    this.id = id || generateId();
    this.type = '';
    this.dimension = null;
    // Top-level items have no parent; the typings do not model that.
    (this as { parent: unknown }).parent = null;
    this.containerEl = createDiv();
    this.resizeHandleEl = createEl('hr', { cls: ['workspace-leaf-resize-handle', 'tappable'] });
    this.containerEl.appendChild(this.resizeHandleEl);
    itemByEl.set(this.containerEl, this);
    this.resizeHandleEl.addEventListener('pointerdown', (evt) => this.onResizeStart(evt));
  }

  getRoot(): WorkspaceItem {
    let item: WorkspaceItem = this;
    while (item.parent) item = item.parent;
    return item;
  }

  getContainer(): WorkspaceContainer {
    const root = this.getRoot();
    // Leaves in a drawer belong to the main window's container too.
    return root instanceof WorkspaceContainer ? root : (this.workspace.rootSplit as unknown as WorkspaceContainer);
  }

  setDimension(dimension: number | null): void {
    this.dimension = dimension;
    // The stylesheet gives split children `flex: 1 1 0`; the share only changes the grow factor.
    this.containerEl.style.flexGrow = dimension === null ? '' : String(dimension);
  }

  /** The node written to the layout file. */
  serialize(): LayoutNode {
    const node: LayoutNode = { id: this.id, type: this.type };
    if (this.dimension !== null) node.dimension = this.dimension;
    return node;
  }

  /** Dragging the handle moves the border between this item and its previous sibling in a split. */
  protected onResizeStart(evt: PointerEvent): void {
    const parent = this.parent;
    if (!(parent instanceof WorkspaceSplit) || evt.button !== 0) return;
    const index = parent.children.indexOf(this);
    if (index <= 0) return;
    const previous = parent.children[index - 1] as WorkspaceItem;
    const horizontalAxis = parent.direction === 'vertical';
    const size = (el: HTMLElement): number => {
      const rect = el.getBoundingClientRect();
      return horizontalAxis ? rect.width : rect.height;
    };
    const total = size(previous.containerEl) + size(this.containerEl);
    const startPrevious = size(previous.containerEl);
    if (total <= 0) return;
    parent.recomputeDimensions();
    const shareTotal = (previous.dimension ?? 0) + (this.dimension ?? 0);
    const start = horizontalAxis ? evt.clientX : evt.clientY;
    const min = Math.min(MIN_PANE_PX, total / 2);
    trackPointer(evt, this.resizeHandleEl, {
      move: (move) => {
        const delta = (horizontalAxis ? move.clientX : move.clientY) - start;
        const px = Math.max(min, Math.min(total - min, startPrevious + delta));
        const share = (px / total) * shareTotal;
        previous.setDimension(round2(share));
        this.setDimension(round2(shareTotal - share));
        this.workspace.requestResize();
      },
      end: () => {
        this.workspace.requestResize();
        this.workspace.requestSaveLayout();
      },
    });
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

interface PointerTrack {
  move(evt: PointerEvent): void;
  end(evt: PointerEvent): void;
}

/** Follows one pointer from `pointerdown` to release, with capture so the drag survives leaving the handle. */
export function trackPointer(down: PointerEvent, el: HTMLElement, handlers: PointerTrack): void {
  down.preventDefault();
  const doc = el.ownerDocument;
  const id = down.pointerId;
  try {
    el.setPointerCapture(id);
  } catch {
    // Synthetic events have no active pointer to capture; the document listeners below still follow it.
  }
  el.addClass('is-dragging');
  doc.body.addClass('is-grabbing');
  const onMove = (evt: PointerEvent): void => {
    if (evt.pointerId === id) handlers.move(evt);
  };
  const onEnd = (evt: PointerEvent): void => {
    if (evt.pointerId !== id) return;
    doc.removeEventListener('pointermove', onMove, true);
    doc.removeEventListener('pointerup', onEnd, true);
    doc.removeEventListener('pointercancel', onEnd, true);
    try {
      el.releasePointerCapture(id);
    } catch {
      // Already released.
    }
    el.removeClass('is-dragging');
    doc.body.removeClass('is-grabbing');
    handlers.end(evt);
  };
  doc.addEventListener('pointermove', onMove, true);
  doc.addEventListener('pointerup', onEnd, true);
  doc.addEventListener('pointercancel', onEnd, true);
}

export abstract class WorkspaceParent extends WorkspaceItem implements O.WorkspaceParent {
  children: WorkspaceItem[];

  constructor(workspace: Workspace, id?: string) {
    super(workspace, id);
    this.children = [];
  }

  /** Where the children's elements live. */
  protected get childrenEl(): HTMLElement {
    return this.containerEl;
  }

  insertChild(index: number, child: WorkspaceItem): void {
    if (child.parent) child.parent.removeChild(child);
    const at = Math.max(0, Math.min(index, this.children.length));
    const before = this.children[at]?.containerEl ?? null;
    this.children.splice(at, 0, child);
    (child as { parent: WorkspaceParent }).parent = this;
    this.childrenEl.insertBefore(child.containerEl, before && before.parentElement === this.childrenEl ? before : null);
    this.onChildrenChanged();
  }

  removeChild(child: WorkspaceItem): void {
    const index = this.children.indexOf(child);
    if (index === -1) return;
    this.children.splice(index, 1);
    (child as { parent: unknown }).parent = null;
    child.containerEl.detach();
    this.onChildRemoved(child, index);
    this.onChildrenChanged();
  }

  /** Swaps the child at `index` for `child`, which takes over its place and its share. */
  replaceChild(index: number, child: WorkspaceItem): void {
    const old = this.children[index];
    if (!old) {
      this.insertChild(index, child);
      return;
    }
    if (old === child) return;
    if (child.parent) child.parent.removeChild(child);
    // In one step: a moment with one child fewer would reset the shares of the others.
    this.children[index] = child;
    (old as { parent: unknown }).parent = null;
    (child as { parent: WorkspaceParent }).parent = this;
    this.childrenEl.insertBefore(child.containerEl, old.containerEl);
    old.containerEl.detach();
    child.setDimension(old.dimension);
    this.onChildrenChanged();
  }

  protected onChildRemoved(_child: WorkspaceItem, _index: number): void {}

  protected onChildrenChanged(): void {}

  serialize(): LayoutNode {
    return { ...super.serialize(), children: this.children.map((child) => child.serialize()) };
  }
}

/** Calls `callback` for every leaf under `item`; stops and returns `true` when a callback returns `true`. */
export function iterateLeaves(item: WorkspaceItem | null | undefined, callback: (leaf: WorkspaceLeaf) => unknown): boolean {
  if (!item) return false;
  if (item.type === 'leaf') return callback(item as unknown as WorkspaceLeaf) === true;
  const children = (item as WorkspaceParent).children;
  if (!children) return false;
  for (const child of children.slice()) if (iterateLeaves(child, callback)) return true;
  return false;
}

export class WorkspaceSplit extends WorkspaceParent implements O.WorkspaceSplit {
  parent!: WorkspaceParent;
  /** `vertical`: children side by side; `horizontal`: stacked top to bottom. */
  direction: O.SplitDirection;

  constructor(workspace: Workspace, direction: O.SplitDirection = 'vertical', id?: string) {
    super(workspace, id);
    this.type = 'split';
    this.direction = direction;
    this.containerEl.addClasses(['workspace-split', `mod-${direction}`]);
  }

  setDirection(direction: O.SplitDirection): void {
    this.containerEl.removeClass(`mod-${this.direction}`);
    this.direction = direction;
    this.containerEl.addClass(`mod-${direction}`);
  }

  /** Makes the children's shares add up to 100, giving a child without a share an average one. */
  recomputeDimensions(): void {
    const count = this.children.length;
    if (count === 0) return;
    const average = 100 / count;
    const shares = this.children.map((child) => (child.dimension && child.dimension > 0 ? child.dimension : average));
    const sum = shares.reduce((a, b) => a + b, 0);
    this.children.forEach((child, i) => child.setDimension(round2(((shares[i] as number) / sum) * 100)));
  }

  protected onChildrenChanged(): void {
    // A lone child fills the split and needs no stored share.
    if (this.children.length === 1) (this.children[0] as WorkspaceItem).setDimension(null);
    else if (this.children.some((child) => child.dimension !== null)) this.recomputeDimensions();
  }

  serialize(): LayoutNode {
    return { ...super.serialize(), direction: this.direction };
  }
}

export class WorkspaceTabs extends WorkspaceParent implements O.WorkspaceTabs {
  parent!: WorkspaceSplit;
  declare children: WorkspaceLeaf[];
  /** Index of the tab on show. */
  currentTab: number;
  /** Stacked (sliding) tabs: kept for the layout file; the stacked presentation is not built yet. */
  stacked: boolean;
  tabHeaderContainerEl: HTMLElement;
  tabHeaderContainerInnerEl: HTMLElement;
  newTabButtonEl: HTMLElement;
  tabHeaderSpacerEl: HTMLElement;
  tabListButtonEl: HTMLElement;
  tabsContainerEl: HTMLElement;

  constructor(workspace: Workspace, id?: string) {
    super(workspace, id);
    this.type = 'tabs';
    this.currentTab = 0;
    this.stacked = false;
    this.containerEl.addClass('workspace-tabs');
    this.tabHeaderContainerEl = this.containerEl.createDiv('workspace-tab-header-container');
    this.tabHeaderContainerInnerEl = this.tabHeaderContainerEl.createDiv('workspace-tab-header-container-inner');
    this.tabHeaderContainerInnerEl.setAttribute('role', 'tablist');
    this.tabHeaderContainerInnerEl.style.setProperty('--animation-dur', '250ms');

    this.newTabButtonEl = this.tabHeaderContainerEl.createDiv('workspace-tab-header-new-tab');
    const newTab = this.newTabButtonEl.createSpan({ cls: 'clickable-icon', attr: { 'aria-label': t('tab.new') } });
    setIcon(newTab, 'lucide-plus');
    makeClickable(newTab);
    newTab.addEventListener('click', () => {
      const leaf = this.workspace.createLeafInTabGroup(this);
      this.workspace.setActiveLeaf(leaf, { focus: true });
    });

    this.tabHeaderSpacerEl = this.tabHeaderContainerEl.createDiv('workspace-tab-header-spacer');

    this.tabListButtonEl = this.tabHeaderContainerEl.createDiv('workspace-tab-header-tab-list');
    const tabList = this.tabListButtonEl.createSpan({ cls: 'clickable-icon', attr: { 'aria-label': t('tab.list') } });
    setIcon(tabList, 'lucide-chevron-down');
    makeClickable(tabList);
    tabList.addEventListener('click', (evt) => this.showTabListMenu(evt));

    this.tabsContainerEl = this.containerEl.createDiv('workspace-tab-container');
  }

  protected get childrenEl(): HTMLElement {
    return this.tabsContainerEl;
  }

  insertChild(index: number, child: WorkspaceItem): void {
    const leaf = child as WorkspaceLeaf;
    const current = this.children[this.currentTab];
    super.insertChild(index, leaf);
    const at = this.children.indexOf(leaf);
    const beforeHeader = this.children[at + 1]?.tabHeaderEl ?? null;
    leaf.tabHeaderEl.setAttribute('draggable', 'true');
    this.tabHeaderContainerInnerEl.insertBefore(leaf.tabHeaderEl, beforeHeader);
    // Keep showing the tab that was on show; the caller selects the new one when it should be.
    this.currentTab = current ? this.children.indexOf(current) : 0;
    this.updateTabDisplay();
  }

  protected onChildRemoved(child: WorkspaceItem, index: number): void {
    const leaf = child as WorkspaceLeaf;
    leaf.tabHeaderEl.detach();
    if (index < this.currentTab) this.currentTab -= 1;
    else if (index === this.currentTab) this.currentTab = Math.min(index, Math.max(0, this.children.length - 1));
    this.updateTabDisplay();
    const shown = this.children[this.currentTab];
    if (shown && this.workspace.layoutLoaded) void shown.onShown();
  }

  /** Brings a tab to the front of this group. Does not change the active leaf. */
  selectTab(leaf: WorkspaceLeaf): void {
    const index = this.children.indexOf(leaf);
    if (index !== -1) this.selectTabIndex(index);
  }

  selectTabIndex(index: number): void {
    if (index < 0 || index >= this.children.length) return;
    const changed = index !== this.currentTab;
    this.currentTab = index;
    this.updateTabDisplay();
    const leaf = this.children[index] as WorkspaceLeaf;
    void leaf.onShown();
    if (changed) {
      this.workspace.requestSaveLayout();
      this.workspace.requestResize();
    }
  }

  /** Mirrors `currentTab` into the DOM: `is-active` on the header, inline `display:none` on hidden leaves. */
  updateTabDisplay(): void {
    const activeGroup = this.workspace.activeLeaf?.parent === this;
    this.children.forEach((leaf, i) => {
      const current = i === this.currentTab;
      leaf.tabHeaderEl.toggleClass('is-active', current);
      leaf.tabHeaderEl.toggleClass('mod-active', current && activeGroup);
      leaf.tabHeaderEl.toggleClass('is-before-active', i === this.currentTab - 1);
      leaf.tabHeaderEl.setAttribute('aria-selected', String(current));
      leaf.containerEl.style.display = current ? '' : 'none';
    });
  }

  private showTabListMenu(evt: MouseEvent): void {
    const menu = new Menu();
    for (const leaf of this.children) {
      menu.addItem((item) => {
        item
          .setTitle(leaf.getDisplayText())
          .setIcon(leaf.getIcon())
          .setChecked(leaf === this.children[this.currentTab])
          .onClick(() => this.workspace.setActiveLeaf(leaf, { focus: true }));
      });
    }
    menu.showAtMouseEvent(evt);
  }

  serialize(): LayoutNode {
    const node = super.serialize();
    if (this.currentTab !== 0) node.currentTab = this.currentTab;
    if (this.stacked) node.stacked = true;
    return node;
  }
}

export abstract class WorkspaceContainer extends WorkspaceSplit implements O.WorkspaceContainer {
  abstract win: Window;
  abstract doc: Document;
}

export class WorkspaceRoot extends WorkspaceContainer implements O.WorkspaceRoot {
  win: Window;
  doc: Document;

  constructor(workspace: Workspace, id?: string) {
    // The root is always `vertical`, whatever the layout file says (VF §1.6).
    super(workspace, 'vertical', id);
    this.win = window;
    this.doc = document;
    this.containerEl.addClasses(['mod-root', 'mod-visible']);
  }
}

/** Pop-out windows do not exist in a browser tab: the object is there, always empty. */
export class WorkspaceFloating extends WorkspaceParent implements O.WorkspaceFloating {
  parent!: WorkspaceParent;

  constructor(workspace: Workspace, id?: string) {
    super(workspace, id);
    this.type = 'floating';
    this.containerEl.addClass('workspace-floating');
  }
}

/** Never instantiated by the host (no pop-outs); exported because plugins test `instanceof`. */
export class WorkspaceWindow extends WorkspaceContainer implements O.WorkspaceWindow {
  win: Window;
  doc: Document;

  constructor(workspace: Workspace, id?: string) {
    super(workspace, 'vertical', id);
    this.type = 'window';
    this.win = window;
    this.doc = document;
  }
}

/**
 * The desktop sidebar class. HakDoc's sidebars are drawers on every device, so the host never
 * creates one; it is a working split with a collapsed flag for plugins that construct or test it.
 */
export class WorkspaceSidedock extends WorkspaceSplit implements O.WorkspaceSidedock {
  collapsed: boolean;
  width: number;

  constructor(workspace: Workspace, side: 'left' | 'right' = 'left', id?: string) {
    super(workspace, 'horizontal', id);
    this.collapsed = false;
    this.width = 300;
    this.containerEl.addClasses(
      side === 'left' ? ['mod-sidedock', 'mod-primary-split', 'mod-left-split'] : ['mod-sidedock', 'mod-secondary-split', 'mod-right-split'],
    );
  }

  toggle(): void {
    if (this.collapsed) this.expand();
    else this.collapse();
  }

  collapse(): void {
    if (this.collapsed) return;
    this.collapsed = true;
    this.containerEl.addClass('is-sidedock-collapsed');
    this.workspace?.onLayoutChange();
  }

  expand(): void {
    if (!this.collapsed) return;
    this.collapsed = false;
    this.containerEl.removeClass('is-sidedock-collapsed');
    this.workspace?.onLayoutChange();
  }

  serialize(): LayoutNode {
    const node = super.serialize();
    node.width = this.width;
    if (this.collapsed) node.collapsed = true;
    return node;
  }
}

/**
 * A sidebar (dom-and-css §9). Leaves are direct children (no tab-group level); one is on show and a
 * pane picker switches between them. Phone: slides over the content. Tablet: a floating panel, or a
 * docked, resizable column when pinned.
 */
export class WorkspaceMobileDrawer extends WorkspaceParent implements O.WorkspaceMobileDrawer {
  parent!: WorkspaceParent;
  declare children: WorkspaceLeaf[];
  side: 'left' | 'right';
  collapsed: boolean;
  /** Docked as a column on the tablet profile. Kept, but without effect, on the phone profile. */
  pinned: boolean;
  /** Width in px while pinned; `null` leaves it to the stylesheet. */
  pinnedSize: number | null;
  /** Whether the docked column was closed by the user; survives a visit to the phone profile. */
  pinnedCollapsed: boolean;
  currentTab: number;
  innerEl: HTMLElement;
  headerEl: HTMLElement;
  headerNameTextEl: HTMLElement;
  headerInfoEl: HTMLElement;
  settingsButtonEl: HTMLElement | null;
  pinButtonEl: HTMLElement;
  tabContainerEl: HTMLElement;
  activeTabContainerEl: HTMLElement;
  tabOptionsEl: HTMLElement;
  tabSelectEl: HTMLElement;
  tabSelectIconEl: HTMLElement;
  tabSelectTitleEl: HTMLElement;
  tabOptionsListEl: HTMLElement;
  activeTabContentEl: HTMLElement;
  private hideTimer: ReturnType<typeof setTimeout> | null;

  constructor(workspace: Workspace, side: 'left' | 'right', id?: string) {
    super(workspace, id);
    this.type = 'mobile-drawer';
    this.side = side;
    this.collapsed = true;
    this.pinned = false;
    this.pinnedSize = null;
    this.pinnedCollapsed = false;
    this.currentTab = 0;
    this.hideTimer = null;

    const left = side === 'left';
    this.containerEl.addClasses(['workspace-drawer', left ? 'mod-primary' : 'mod-secondary', left ? 'mod-left' : 'mod-right']);
    this.containerEl.style.display = 'none';
    this.innerEl = createDiv('workspace-drawer-inner');
    // The handle is the drawer's last child (DC §9), the inner panel its first.
    this.containerEl.insertBefore(this.innerEl, this.resizeHandleEl);
    this.resizeHandleEl.setAttribute('data-ignore-swipe', '');

    this.headerEl = this.innerEl.createDiv('workspace-drawer-header');
    const headerLeftEl = this.headerEl.createDiv('workspace-drawer-header-left');
    const nameEl = headerLeftEl.createDiv('workspace-drawer-header-name');
    if (left) {
      const switcherEl = nameEl.createEl('label', { cls: 'workspace-drawer-header-switcher' });
      this.headerNameTextEl = switcherEl.createSpan('workspace-drawer-header-name-text');
      setIcon(switcherEl.createSpan('workspace-drawer-header-name-chevron'), 'lucide-chevrons-up-down');
      // One vault per server: the native picker of the reference has a single entry here.
      switcherEl.createEl('select').createEl('option');
    } else {
      this.headerNameTextEl = nameEl.createDiv('workspace-drawer-header-name-text');
    }
    this.headerInfoEl = headerLeftEl.createDiv('workspace-drawer-header-info');

    this.settingsButtonEl = null;
    if (left) {
      const settingsEl = this.headerEl.createDiv({
        cls: ['clickable-icon', 'workspace-drawer-header-icon', 'mod-raised', 'mod-settings'],
        attr: { 'aria-label': t('drawer.settings') },
      });
      setIcon(settingsEl, 'lucide-settings');
      makeClickable(settingsEl);
      settingsEl.addEventListener('click', () => this.workspace.openSettings());
      this.settingsButtonEl = settingsEl;
    }
    this.pinButtonEl = this.headerEl.createDiv({
      cls: ['clickable-icon', 'workspace-drawer-header-icon', 'mod-raised', 'mod-pin'],
      attr: { 'aria-label': t('drawer.pin') },
    });
    setIcon(this.pinButtonEl, 'lucide-pin');
    makeClickable(this.pinButtonEl);
    this.pinButtonEl.addEventListener('click', () => this.setPinned(!this.pinned));

    this.tabContainerEl = this.innerEl.createDiv('workspace-drawer-tab-container');
    this.activeTabContainerEl = this.tabContainerEl.createDiv('workspace-drawer-active-tab-container');
    this.tabOptionsEl = this.activeTabContainerEl.createDiv({ cls: ['workspace-drawer-tab-options', 'is-collapsed'] });
    this.tabSelectEl = this.tabOptionsEl.createDiv({
      cls: ['workspace-tab-header', 'workspace-drawer-tab-select'],
      attr: { 'data-ignore-swipe': '', 'aria-label': t('drawer.select-pane'), 'aria-expanded': 'false' },
    });
    const selectInnerEl = this.tabSelectEl.createDiv('workspace-tab-header-inner');
    this.tabSelectIconEl = selectInnerEl.createSpan('workspace-tab-header-inner-icon');
    this.tabSelectTitleEl = selectInnerEl.createSpan('workspace-tab-header-inner-title');
    setIcon(selectInnerEl.createDiv('workspace-tab-header-inner-chevron'), 'lucide-chevron-down');
    makeClickable(this.tabSelectEl);
    this.tabSelectEl.addEventListener('click', () => this.setTabOptionsOpen(this.tabOptionsEl.hasClass('is-collapsed')));
    this.tabOptionsListEl = this.tabOptionsEl.createDiv('workspace-drawer-tab-options-list');
    this.activeTabContentEl = this.activeTabContainerEl.createDiv('workspace-drawer-active-tab-content');

    this.containerEl.addEventListener('keydown', (evt) => {
      if (evt.key === 'Escape' && !evt.defaultPrevented && !this.isDocked() && !this.collapsed) {
        evt.preventDefault();
        this.collapse();
      }
    });
    this.updateProfile();
  }

  protected get childrenEl(): HTMLElement {
    return this.activeTabContentEl;
  }

  /** A docked drawer is a column next to the root split; any other open drawer lies over the content. */
  isDocked(): boolean {
    return this.pinned && Platform.canPinSidebar;
  }

  insertChild(index: number, child: WorkspaceItem): void {
    const leaf = child as WorkspaceLeaf;
    const current = this.children[this.currentTab];
    super.insertChild(index, leaf);
    const at = this.children.indexOf(leaf);
    const beforeHeader = this.children[at + 1]?.tabHeaderEl ?? null;
    leaf.tabHeaderEl.setAttribute('draggable', 'false');
    this.tabOptionsListEl.insertBefore(leaf.tabHeaderEl, beforeHeader);
    this.currentTab = current ? this.children.indexOf(current) : 0;
    this.updateTabDisplay();
  }

  protected onChildRemoved(child: WorkspaceItem, index: number): void {
    const leaf = child as WorkspaceLeaf;
    leaf.tabHeaderEl.detach();
    if (index < this.currentTab) this.currentTab -= 1;
    else if (index === this.currentTab) this.currentTab = Math.min(index, Math.max(0, this.children.length - 1));
    this.updateTabDisplay();
    const shown = this.children[this.currentTab];
    if (shown && !this.collapsed && this.workspace.layoutLoaded) void shown.onShown();
  }

  selectTab(leaf: WorkspaceLeaf): void {
    const index = this.children.indexOf(leaf);
    if (index !== -1) this.selectTabIndex(index);
  }

  selectTabIndex(index: number): void {
    if (index < 0 || index >= this.children.length) return;
    const changed = index !== this.currentTab;
    this.currentTab = index;
    this.setTabOptionsOpen(false);
    this.updateTabDisplay();
    if (!this.collapsed) void (this.children[index] as WorkspaceLeaf).onShown();
    if (changed) {
      this.workspace.requestSaveLayout();
      this.workspace.requestResize();
    }
  }

  updateTabDisplay(): void {
    this.children.forEach((leaf, i) => {
      const current = i === this.currentTab;
      leaf.tabHeaderEl.toggleClass('is-active', current);
      leaf.tabHeaderEl.setAttribute('aria-selected', String(current));
      leaf.containerEl.style.display = current ? '' : 'none';
    });
    this.updateHeader();
  }

  /** Refreshes the pane picker and the header text from the tab on show. */
  updateHeader(): void {
    const leaf = this.children[this.currentTab];
    this.tabSelectTitleEl.setText(leaf ? leaf.getDisplayText() : '');
    this.tabSelectIconEl.empty();
    if (leaf) setIcon(this.tabSelectIconEl, leaf.getIcon());
    if (this.side === 'right') this.headerNameTextEl.setText(leaf ? leaf.getDisplayText() : '');
  }

  private setTabOptionsOpen(open: boolean): void {
    this.tabOptionsEl.toggleClass('is-collapsed', !open);
    this.tabSelectEl.setAttribute('aria-expanded', String(open));
  }

  toggle(): void {
    if (this.collapsed) this.expand();
    else this.collapse();
  }

  expand(): void {
    if (!this.collapsed) return;
    this.collapsed = false;
    if (this.isDocked()) this.pinnedCollapsed = false;
    if (this.hideTimer !== null) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    this.containerEl.style.display = '';
    this.refreshHeaderInfo();
    const shown = this.children[this.currentTab];
    if (shown && this.workspace.layoutLoaded) void shown.onShown();
    this.workspace.onDrawerToggled(this);
  }

  collapse(): void {
    if (this.collapsed) return;
    this.collapsed = true;
    if (this.isDocked()) this.pinnedCollapsed = true;
    this.setTabOptionsOpen(false);
    if (this.hideTimer !== null) clearTimeout(this.hideTimer);
    // Rendered a little longer so the stylesheet can animate the way out; `display:none` when closed (DC §9).
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      if (this.collapsed) this.containerEl.style.display = 'none';
    }, this.workspace.layoutReady ? DRAWER_HIDE_DELAY_MS : 0);
    this.workspace.onDrawerToggled(this);
  }

  setPinned(pinned: boolean): void {
    if (this.pinned === pinned) return;
    this.pinned = pinned;
    this.pinnedCollapsed = false;
    this.updateProfile();
    this.workspace.onDrawerToggled(this);
    this.workspace.requestSaveLayout();
  }

  setPinnedSize(size: number | null): void {
    this.pinnedSize = size === null ? null : Math.round(Math.max(DRAWER_MIN_PX, Math.min(DRAWER_MAX_PX, size)));
    this.updateProfile();
  }

  /** Re-applies what depends on the phone/tablet profile: the docked class and the inline width. */
  updateProfile(): void {
    const docked = this.isDocked();
    this.containerEl.toggleClass('is-pinned', docked);
    this.containerEl.style.width = docked && this.pinnedSize !== null ? `${this.pinnedSize}px` : '';
    this.pinButtonEl.toggleClass('is-active', this.pinned);
    this.pinButtonEl.setAttribute('aria-label', this.pinned ? t('drawer.unpin') : t('drawer.pin'));
    this.pinButtonEl.setAttribute('aria-pressed', String(this.pinned));
    // Pinning is a tablet feature (Platform.canPinSidebar); the phone has no use for the button.
    this.pinButtonEl.style.display = Platform.canPinSidebar ? '' : 'none';
  }

  private refreshHeaderInfo(): void {
    if (this.side !== 'left') return;
    try {
      const vault = this.app.vault;
      const name = vault.getName();
      this.headerNameTextEl.setText(name);
      const option = this.headerEl.querySelector('option');
      if (option) option.textContent = name;
      const all = vault.getAllLoadedFiles();
      const files = vault.getFiles().length;
      const folders = Math.max(0, all.length - files - 1);
      this.headerInfoEl.setText(`${files} ${t('drawer.files')}, ${folders} ${t('drawer.folders')}`);
    } catch {
      // The vault is another owner's; the header simply stays empty when it cannot answer.
    }
  }

  /** The handle resizes a docked drawer. */
  protected onResizeStart(evt: PointerEvent): void {
    if (!this.isDocked() || evt.button !== 0) return;
    const startWidth = this.containerEl.getBoundingClientRect().width;
    const startX = evt.clientX;
    const sign = this.side === 'left' ? 1 : -1;
    trackPointer(evt, this.resizeHandleEl, {
      move: (move) => {
        this.setPinnedSize(startWidth + sign * (move.clientX - startX));
        this.workspace.requestResize();
      },
      end: () => {
        this.workspace.requestResize();
        this.workspace.requestSaveLayout();
      },
    });
  }

  serialize(): LayoutNode {
    const node: LayoutNode = { id: this.id, type: this.type, children: this.children.map((child) => child.serialize()), currentTab: this.currentTab };
    if (this.pinned) node.pinned = true;
    if (this.pinnedSize !== null) node.pinnedSize = this.pinnedSize;
    // Ours, not in the reference shape: whether a docked drawer was closed. Unknown keys are ignored there.
    if (this.pinned && this.pinnedCollapsed) node.collapsed = true;
    return node;
  }
}
