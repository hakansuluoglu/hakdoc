import type * as O from 'obsidian';
import { setIcon } from '../icons/icons';
import { Menu } from '../ui/menu';
import type * as I from './internal';

/** Makes a non-button element behave like one for keyboard users: focusable, Enter and Space click it. */
export function makeClickable(el: HTMLElement): void {
  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0');
  if (!el.hasAttribute('role') && el.tagName !== 'BUTTON') el.setAttribute('role', 'button');
  if (el.tagName === 'BUTTON') return;
  el.addEventListener('keydown', (evt) => {
    if (evt.target !== el) return;
    if (evt.key === 'Enter' || evt.key === ' ') {
      evt.preventDefault();
      el.click();
    }
  });
}

/**
 * The strip of action icons (plugin-loader §5.3, §6.11; dom-and-css §3.1, §9). It exists from
 * workspace construction, detached, and takes buttons at once; the left drawer adopts
 * `containerEl` when the layout loads.
 */
export class WorkspaceRibbon implements O.WorkspaceRibbon, I.WorkspaceRibbonInternal {
  /** Kept as observed even though nothing reads it here. */
  workspace: O.Workspace;
  side: 'left' | 'right';
  items: I.RibbonItem[];
  containerEl: HTMLElement;
  ribbonItemsEl: HTMLElement;
  ribbonSettingEl: HTMLElement;

  constructor(workspace: O.Workspace, side: 'left' | 'right' = 'left') {
    this.workspace = workspace;
    this.side = side;
    this.items = [];
    // The mobile profile's strip (DC §9). Both spellings of the side, as DC §14 recommends.
    this.containerEl = createDiv({
      cls: ['side-dock-ribbon', side === 'left' ? 'mod-primary' : 'mod-secondary', side === 'left' ? 'mod-left' : 'mod-right', 'workspace-drawer-ribbon'],
    });
    this.ribbonItemsEl = this.containerEl.createDiv('side-dock-actions');
    this.ribbonSettingEl = this.containerEl.createDiv('side-dock-settings');
    this.containerEl.addEventListener('contextmenu', (evt) => {
      if (this.items.every((item) => !item.buttonEl)) return;
      evt.preventDefault();
      this.showItemMenu(evt);
    });
  }

  /** The strip's own menu: one entry per action, checked while it is shown. This is where items get hidden. */
  showItemMenu(evt: MouseEvent): void {
    const menu = new Menu();
    for (const item of this.items) {
      if (!item.callback) continue;
      menu.addItem((menuItem) =>
        menuItem
          .setTitle(item.title)
          .setIcon(item.icon)
          .setChecked(!item.hidden)
          .onClick(() => {
            this.setItemHidden(item.id, !item.hidden);
            (this.workspace as O.Workspace | null)?.requestSaveLayout();
          }),
      );
    }
    menu.showAtMouseEvent(evt);
  }

  makeRibbonItemButton(icon: string, title: string, callback: (evt: MouseEvent) => unknown): HTMLElement {
    const buttonEl = createDiv({ cls: ['clickable-icon', 'side-dock-ribbon-action'] });
    buttonEl.setAttribute('aria-label', title);
    buttonEl.setAttribute('data-tooltip-position', 'right');
    buttonEl.setAttribute('data-tooltip-delay', '300');
    setIcon(buttonEl, icon);
    makeClickable(buttonEl);
    buttonEl.addEventListener('click', (evt) => {
      callback(evt);
    });
    return buttonEl;
  }

  addRibbonItemButton(id: string, icon: string, title: string, callback: (evt: MouseEvent) => unknown): HTMLElement {
    const buttonEl = this.makeRibbonItemButton(icon, title, callback);
    let item = this.items.find((candidate) => candidate.id === id);
    if (item) {
      // A known id (saved order, or an action removed earlier) keeps its place and hidden state.
      item.buttonEl?.detach();
      item.icon = icon;
      item.title = title;
    } else {
      item = { id, icon, title, hidden: false };
      this.items.push(item);
    }
    item.callback = callback;
    item.buttonEl = buttonEl;
    this.placeButton(item);
    return buttonEl;
  }

  removeRibbonAction(id: string): void {
    const item = this.items.find((candidate) => candidate.id === id);
    if (!item) return;
    item.buttonEl?.detach();
    // Only these two go: the entry keeps the order and the hidden flag for the next enable.
    delete item.buttonEl;
    delete item.callback;
  }

  /** Applies `left-ribbon` of the layout file: key order is ribbon order, `true` means hidden. */
  load(data: unknown): void {
    const hiddenItems = (data as { hiddenItems?: unknown } | null | undefined)?.hiddenItems;
    if (!hiddenItems || typeof hiddenItems !== 'object') return;
    const byId = new Map(this.items.map((item) => [item.id, item]));
    const ordered: I.RibbonItem[] = [];
    for (const [id, hidden] of Object.entries(hiddenItems as Record<string, unknown>)) {
      const item = byId.get(id) ?? { id, icon: '', title: '', hidden: false };
      item.hidden = hidden === true;
      byId.delete(id);
      ordered.push(item);
    }
    // Items the file does not know yet go last, in registration order.
    for (const item of this.items) if (byId.has(item.id)) ordered.push(item);
    this.items = ordered;
    for (const item of this.items) item.buttonEl?.detach();
    for (const item of this.items) this.placeButton(item);
  }

  serialize(): { hiddenItems: Record<string, boolean> } {
    const hiddenItems: Record<string, boolean> = {};
    for (const item of this.items) hiddenItems[item.id] = item.hidden;
    return { hiddenItems };
  }

  /** Shows or hides one item and keeps the flag for the layout file. */
  setItemHidden(id: string, hidden: boolean): void {
    const item = this.items.find((candidate) => candidate.id === id);
    if (!item || item.hidden === hidden) return;
    item.hidden = hidden;
    if (hidden) item.buttonEl?.detach();
    else this.placeButton(item);
  }

  show(): void {
    this.containerEl.show();
  }

  hide(): void {
    this.containerEl.hide();
  }

  // Inserts the button where the item order says, among the buttons currently shown.
  private placeButton(item: I.RibbonItem): void {
    if (!item.buttonEl || item.hidden) return;
    const index = this.items.indexOf(item);
    let before: HTMLElement | null = null;
    for (let i = index + 1; i < this.items.length; i++) {
      const next = this.items[i]?.buttonEl;
      if (next && next.parentElement === this.ribbonItemsEl) {
        before = next;
        break;
      }
    }
    this.ribbonItemsEl.insertBefore(item.buttonEl, before);
  }
}
