// Shared by the link panes of this wave (backlinks, outgoing links, outline, tags, properties): the
// one tree-row structure every sidebar pane uses (design/compat/dom-and-css.md §4) and its keyboard
// behaviour. It lives under `backlink/` only because these plugins have no folder in common.
import { getIcon, setIcon } from '@obsidian';

export interface TreeItemOptions {
  /** Extra classes of `.tree-item`. */
  itemCls?: string | string[];
  /** Extra classes of `.tree-item-self`. */
  selfCls?: string | string[];
  /** Renders the fold arrow and makes the row `.mod-collapsible`. */
  collapsible?: boolean;
  collapsed?: boolean;
  /** Icon id shown in front of the label (not the fold arrow). */
  icon?: string;
  text?: string;
  /** Count badge at the end of the row. */
  flair?: string;
  draggable?: boolean;
  /** Creates `.tree-item-children`. */
  children?: boolean;
}

export interface TreeItem {
  el: HTMLElement;
  selfEl: HTMLElement;
  collapseEl: HTMLElement | null;
  iconEl: HTMLElement | null;
  innerEl: HTMLElement;
  flairEl: HTMLElement | null;
  childrenEl: HTMLElement | null;
}

function classes(base: string[], extra?: string | string[]): string[] {
  if (!extra) return base;
  return base.concat(Array.isArray(extra) ? extra : extra.split(/\s+/).filter(Boolean));
}

/** The fold arrow: `.tree-item-icon.collapse-icon > svg.right-triangle`. */
export function createCollapseIcon(parent: HTMLElement, collapsed: boolean, tag: 'div' | 'span' = 'div'): HTMLElement {
  const el = parent.createEl(tag, { cls: 'tree-item-icon collapse-icon' });
  el.toggleClass('is-collapsed', collapsed);
  const triangle = getIcon('right-triangle');
  if (triangle) el.appendChild(triangle);
  return el;
}

/** Builds one `.tree-item` with its row; the caller wires the behaviour. */
export function createTreeItem(parent: HTMLElement, options: TreeItemOptions = {}): TreeItem {
  const el = parent.createDiv({ cls: classes(['tree-item'], options.itemCls) });
  const selfCls = classes(['tree-item-self', 'is-clickable'], options.selfCls);
  if (options.collapsible) selfCls.push('mod-collapsible');
  const selfEl = el.createDiv({ cls: selfCls, attr: { tabindex: '-1' } });
  if (options.draggable) selfEl.setAttribute('draggable', 'true');
  let collapseEl: HTMLElement | null = null;
  if (options.collapsible) {
    collapseEl = createCollapseIcon(selfEl, !!options.collapsed);
    el.toggleClass('is-collapsed', !!options.collapsed);
    selfEl.setAttribute('aria-expanded', String(!options.collapsed));
  }
  let iconEl: HTMLElement | null = null;
  if (options.icon) {
    iconEl = selfEl.createDiv({ cls: 'tree-item-icon' });
    setIcon(iconEl, options.icon);
  }
  const innerEl = selfEl.createDiv({ cls: 'tree-item-inner' });
  if (options.text !== undefined) innerEl.setText(options.text);
  let flairEl: HTMLElement | null = null;
  if (options.flair !== undefined) {
    flairEl = selfEl.createDiv({ cls: 'tree-item-flair-outer' }).createSpan({ cls: 'tree-item-flair', text: options.flair });
  }
  const childrenEl = options.children || options.collapsible ? el.createDiv({ cls: 'tree-item-children' }) : null;
  return { el, selfEl, collapseEl, iconEl, innerEl, flairEl, childrenEl };
}

/** Folds or unfolds a `.tree-item` built by {@link createTreeItem}. */
export function setTreeItemCollapsed(item: Pick<TreeItem, 'el' | 'selfEl' | 'collapseEl'>, collapsed: boolean): void {
  item.el.toggleClass('is-collapsed', collapsed);
  item.collapseEl?.toggleClass('is-collapsed', collapsed);
  item.selfEl.setAttribute('aria-expanded', String(!collapsed));
}

/** Rows the keyboard moves between. */
const ROW_SELECTOR = '.tree-item-self, .search-result-file-match';

function isShown(el: HTMLElement, root: HTMLElement): boolean {
  for (let node: HTMLElement | null = el; node && node !== root; node = node.parentElement) {
    if (node.style.display === 'none') return false;
    if (node.classList.contains('tree-item-children') || node.classList.contains('search-result-file-matches')) {
      if (node.parentElement?.classList.contains('is-collapsed')) return false;
    }
  }
  return true;
}

/**
 * Keyboard use of a pane's tree: one row is in the tab order (roving `tabindex`), the arrow keys
 * move between the rows on show, Right / Left unfold and fold, Enter and Space activate the row
 * like a click. Delegated, so it keeps working when the rows are rebuilt.
 */
export function enableTreeKeyboard(root: HTMLElement): () => void {
  const rows = (): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>(ROW_SELECTOR)).filter((row) => isShown(row, root));
  const rowOf = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof HTMLElement)) return null;
    const row = target.closest<HTMLElement>(ROW_SELECTOR);
    return row && root.contains(row) ? row : null;
  };
  const makeCurrent = (row: HTMLElement): void => {
    // Section headers are buttons and stay in the tab order: they are there when every row is gone.
    for (const other of Array.from(root.querySelectorAll<HTMLElement>(ROW_SELECTOR))) {
      if (other !== row && other.getAttribute('tabindex') === '0' && other.getAttribute('role') !== 'button') other.setAttribute('tabindex', '-1');
    }
    row.setAttribute('tabindex', '0');
  };
  const focusRow = (row: HTMLElement | undefined): void => {
    if (!row) return;
    makeCurrent(row);
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest' });
  };

  const onKeydown = (evt: KeyboardEvent): void => {
    if (evt.defaultPrevented || evt.isComposing || evt.altKey || evt.ctrlKey || evt.metaKey) return;
    const row = rowOf(evt.target);
    // Keys typed into a control inside a row (a button, an input) belong to that control.
    if (!row || evt.target !== row) return;
    const list = rows();
    const index = list.indexOf(row);
    const item = row.parentElement;
    const collapsible = row.classList.contains('mod-collapsible') || row.querySelector(':scope > .collapse-icon') !== null;
    const collapsed = !!item?.classList.contains('is-collapsed') || row.classList.contains('is-collapsed');
    const forward = getComputedStyle(root).direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    const backward = forward === 'ArrowRight' ? 'ArrowLeft' : 'ArrowRight';
    switch (evt.key) {
      case 'ArrowDown':
        focusRow(list[index + 1]);
        break;
      case 'ArrowUp':
        focusRow(list[index - 1]);
        break;
      case 'Home':
        focusRow(list[0]);
        break;
      case 'End':
        focusRow(list[list.length - 1]);
        break;
      case forward:
        if (collapsible && collapsed) row.querySelector<HTMLElement>(':scope > .collapse-icon')?.click();
        else focusRow(list[index + 1]);
        break;
      case backward:
        if (collapsible && !collapsed) row.querySelector<HTMLElement>(':scope > .collapse-icon')?.click();
        else {
          const parentRow = item?.parentElement?.closest('.tree-item')?.querySelector<HTMLElement>(':scope > .tree-item-self');
          if (parentRow && root.contains(parentRow)) focusRow(parentRow);
        }
        break;
      case 'Enter':
      case ' ':
        row.click();
        break;
      default:
        return;
    }
    evt.preventDefault();
  };
  const onFocusin = (evt: FocusEvent): void => {
    const row = rowOf(evt.target);
    if (row && evt.target === row) makeCurrent(row);
  };
  root.addEventListener('keydown', onKeydown);
  root.addEventListener('focusin', onFocusin);
  return () => {
    root.removeEventListener('keydown', onKeydown);
    root.removeEventListener('focusin', onFocusin);
  };
}

/** After a rebuild: exactly one row on show is in the tab order (the active one when there is one). */
export function refreshTreeTabStop(root: HTMLElement): void {
  const all = Array.from(root.querySelectorAll<HTMLElement>(ROW_SELECTOR));
  if (all.length === 0) return;
  for (const row of all) if (row.getAttribute('tabindex') !== '-1' && row.getAttribute('role') !== 'button') row.setAttribute('tabindex', '-1');
  const shown = all.filter((row) => isShown(row, root) && row.getAttribute('role') !== 'button');
  const current = shown.find((row) => row.classList.contains('is-active')) ?? shown[0];
  current?.setAttribute('tabindex', '0');
}

/** Makes an element that is not a `<button>` behave like one for the keyboard and assistive tech. */
export function asButton(el: HTMLElement, label?: string): HTMLElement {
  el.setAttribute('role', 'button');
  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0');
  if (label !== undefined) el.setAttribute('aria-label', label);
  el.addEventListener('keydown', (evt) => {
    if (evt.target !== el || evt.defaultPrevented) return;
    if (evt.key === 'Enter' || evt.key === ' ') {
      evt.preventDefault();
      evt.stopPropagation();
      el.click();
    }
  });
  return el;
}
