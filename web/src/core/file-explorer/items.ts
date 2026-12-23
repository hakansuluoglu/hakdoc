// The rows of the file tree (design/compat/dom-and-css.md §4.1). One object per file or folder for
// as long as it exists; the view attaches and detaches the elements as rows scroll in and out, so an
// item keeps its identity (and a rename in progress keeps its caret) across re-renders.
import { getIcon } from '@obsidian';
import type { TAbstractFile, TFile, TFolder } from 'obsidian';

let nextId = 1;

/** What the view tells a row about itself on every render. */
export interface RowState {
  depth: number;
  active: boolean;
  selected: boolean;
  focused: boolean;
  draggable: boolean;
  /** Inline indent of the row for its depth: `[margin-inline-start, padding-inline-start]`, or `null` for depth 0. */
  indent: [string, string] | null;
}

export abstract class ExplorerItem<T extends TAbstractFile = TAbstractFile> {
  file: T;
  /** `div.tree-item`. */
  el: HTMLElement;
  /** `div.tree-item-self`: the row. */
  selfEl: HTMLElement;
  /** `div.tree-item-inner`: the label. */
  innerEl: HTMLElement;
  /** Set while the label is being edited; the label text is then the user's. */
  renaming = false;
  private shown: Partial<RowState> = {};
  private shownPath = '';
  private shownName = '';

  constructor(file: T, cls: string, selfCls: string[], innerCls: string) {
    this.file = file;
    this.el = createDiv({ cls: ['tree-item', cls] });
    this.selfEl = this.el.createDiv({ cls: ['tree-item-self', ...selfCls, 'is-clickable'], attr: { role: 'treeitem', id: `file-explorer-row-${nextId++}` } });
    this.innerEl = createDiv({ cls: ['tree-item-inner', innerCls] });
  }

  /** Older name of `selfEl`, still read by plugins. */
  get titleEl(): HTMLElement {
    return this.selfEl;
  }

  /** Older name of `innerEl`, still read by plugins. */
  get titleInnerEl(): HTMLElement {
    return this.innerEl;
  }

  /** The name as the label shows it. */
  abstract displayName(): string;

  /** Brings the path-dependent parts of the row up to date (after creation and after a rename). */
  syncFile(): void {
    const file = this.file;
    if (this.shownPath !== file.path) {
      this.shownPath = file.path;
      this.selfEl.setAttribute('data-path', file.path);
    }
    const name = this.displayName();
    if (!this.renaming && this.shownName !== name) {
      this.shownName = name;
      this.innerEl.setText(name);
    }
  }

  /** Forces the label back to the file's name (after an abandoned edit). */
  resetLabel(): void {
    this.shownName = this.displayName();
    this.innerEl.setText(this.shownName);
  }

  /** Applies what changed since the last render; untouched attributes cost nothing. */
  sync(state: RowState): void {
    this.syncFile();
    const shown = this.shown;
    const self = this.selfEl;
    if (shown.depth !== state.depth || shown.indent?.[0] !== state.indent?.[0] || shown.indent?.[1] !== state.indent?.[1]) {
      self.setAttribute('aria-level', String(state.depth + 1));
      self.style.marginInlineStart = state.indent ? state.indent[0] : '';
      self.style.paddingInlineStart = state.indent ? state.indent[1] : '';
    }
    if (shown.active !== state.active) self.toggleClass('is-active', state.active);
    if (shown.selected !== state.selected) {
      self.toggleClass('is-selected', state.selected);
      self.setAttribute('aria-selected', String(state.selected));
    }
    if (shown.focused !== state.focused) self.toggleClass('has-focus', state.focused);
    if (shown.draggable !== state.draggable) {
      if (state.draggable) self.setAttribute('draggable', 'true');
      else self.removeAttribute('draggable');
    }
    this.shown = { ...state };
  }
}

export class FileItem extends ExplorerItem<TFile> {
  /** `div.nav-file-tag`: the extension of a file that is not Markdown. */
  tagEl: HTMLElement | null = null;

  constructor(file: TFile) {
    super(file, 'nav-file', ['nav-file-title', 'tappable'], 'nav-file-title-content');
    this.selfEl.appendChild(this.innerEl);
    this.syncFile();
  }

  displayName(): string {
    return this.file.basename;
  }

  syncFile(): void {
    super.syncFile();
    const extension = this.file.extension;
    const tag = extension && extension !== 'md' ? extension : '';
    if (tag) {
      if (!this.tagEl) this.tagEl = this.selfEl.createDiv('nav-file-tag');
      if (this.tagEl.textContent !== tag) this.tagEl.setText(tag);
    } else if (this.tagEl) {
      this.tagEl.remove();
      this.tagEl = null;
    }
  }
}

export class FolderItem extends ExplorerItem<TFolder> {
  /** `div.tree-item-icon.collapse-icon`. */
  collapseEl: HTMLElement;
  /** `div.tree-item-children`. */
  childrenEl: HTMLElement;
  /** First child of `childrenEl`: stands in for the child rows that are not rendered. */
  sizerEl: HTMLElement;
  collapsed = true;
  /** Asks the view to fold or unfold the folder. */
  private toggleFold: (folder: TFolder, collapsed: boolean) => void;

  constructor(file: TFolder, toggleFold: (folder: TFolder, collapsed: boolean) => void) {
    super(file, 'nav-folder', ['nav-folder-title', 'mod-collapsible'], 'nav-folder-title-content');
    this.toggleFold = toggleFold;
    this.collapseEl = this.selfEl.createDiv({ cls: ['tree-item-icon', 'collapse-icon', 'is-collapsed'] });
    const arrow = getIcon('right-triangle');
    if (arrow) this.collapseEl.appendChild(arrow);
    this.selfEl.appendChild(this.innerEl);
    this.childrenEl = this.el.createDiv({ cls: ['tree-item-children', 'nav-folder-children'], attr: { role: 'group' } });
    this.sizerEl = this.childrenEl.createDiv();
    this.el.addClass('is-collapsed');
    this.selfEl.setAttribute('aria-expanded', 'false');
    this.syncFile();
  }

  displayName(): string {
    return this.file.name;
  }

  /** Shows the fold state. Does not change it: the view owns that (`setCollapsed` asks for a change). */
  showCollapsed(collapsed: boolean): void {
    if (this.collapsed === collapsed) return;
    this.collapsed = collapsed;
    this.el.toggleClass('is-collapsed', collapsed);
    this.collapseEl.toggleClass('is-collapsed', collapsed);
    this.selfEl.setAttribute('aria-expanded', String(!collapsed));
  }

  /** Folds or unfolds the folder; the name plugins call. */
  setCollapsed(collapsed: boolean, _animate?: boolean): void {
    this.toggleFold(this.file, collapsed);
  }
}

/**
 * Makes `container` hold exactly `wanted` after `sizer`, in that order. Elements already in place
 * are not touched, so a row keeps the focus and the caret while its neighbours come and go.
 */
export function syncChildren(container: HTMLElement, sizer: HTMLElement, wanted: HTMLElement[]): void {
  const keep = new Set<Node>(wanted);
  let node = sizer.nextSibling;
  while (node) {
    const next = node.nextSibling;
    if (!keep.has(node)) container.removeChild(node);
    node = next;
  }
  let cursor = sizer.nextSibling;
  for (const el of wanted) {
    if (el === cursor) cursor = cursor.nextSibling;
    else container.insertBefore(el, cursor);
  }
}
