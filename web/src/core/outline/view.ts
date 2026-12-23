// The outline pane (design/compat/dom-and-css.md §4.4): the heading tree of the note in the main
// area. Headings come from the note's live text, so a click lands on the right line while the note
// is being typed in; the cache only catches up after the debounced save.
import type * as O from 'obsidian';
import { ItemView, MarkdownView, Menu } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import { extractMetadata } from '@shared/markdown/metadata.ts';
import { NoteFollower, editNoteText, findMarkdownLeaf, findMarkdownView, readLiveText } from '../backlink/kit/active-note';
import { inlineToPlain } from '../backlink/kit/inline';
import { onLongPress } from '../backlink/kit/long-press';
import { NavHeader } from '../backlink/kit/nav-header';
import { createTreeItem, enableTreeKeyboard, refreshTreeTabStop, setTreeItemCollapsed, type TreeItem } from '../backlink/kit/tree';
import {
  buildOutline,
  canMoveSection,
  currentHeadingIndex,
  filterOutline,
  headingKeys,
  moveSection,
  outlineSignature,
  siblingIndex,
  type OutlineHeading,
  type OutlineNode,
} from './model';
import { STRINGS } from './strings';

export const OUTLINE_VIEW_TYPE = 'outline';

interface OutlineState {
  followCursor: boolean;
  showSearch: boolean;
  searchQuery: string;
}

interface Row {
  item: TreeItem;
  index: number;
}

export function headingsOfText(text: string): OutlineHeading[] {
  return parseOutline(text).headings;
}

/** The headings of a note and the line its text starts on (after the properties and blank lines). */
export function parseOutline(text: string): { headings: OutlineHeading[]; leadLine: number } {
  const meta = extractMetadata(text);
  const headings = (meta.headings ?? []).map((heading) => ({
    heading: heading.heading,
    level: heading.level,
    line: heading.position.start.line,
    endLine: heading.position.end.line,
  }));
  const first = (meta.sections ?? []).find((section) => section.type !== 'yaml');
  return { headings, leadLine: first ? first.position.start.line : 0 };
}

export class OutlineView extends ItemView {
  private nav: NavHeader;
  private treeEl: HTMLElement;
  private emptyEl: HTMLElement;
  private searchButtonEl: HTMLElement;
  private collapseButtonEl: HTMLElement;
  private follower: NoteFollower;
  private headings: OutlineHeading[] = [];
  /** Line of the first block of the note's body. */
  private leadLine = 0;
  private keys: string[] = [];
  private signature: string | null = null;
  private rows = new Map<number, Row>();
  /** Folded headings, by {@link headingKeys}. */
  private collapsed = new Set<string>();
  private activeIndex = -1;
  /**
   * The heading that was picked stays highlighted until the reader scrolls away from where the
   * jump ended: at the end of a note the heading cannot reach the top edge, and the scroll
   * position alone would point at the heading before it.
   */
  private picked: { index: number; scroll: number | null; settleUntil: number } | null = null;
  private scrollFrame: number | null = null;
  private generation = 0;
  private dragIndex = -1;
  /** Text that arrived while the pane was hidden; read when it is shown again. */
  private unseenText: string | null = null;
  private state: OutlineState = { followCursor: false, showSearch: false, searchQuery: '' };

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.icon = 'lucide-list';
    // A sidebar pane is never the target of "open this note here".
    this.navigation = false;
    this.nav = new NavHeader(this.containerEl);
    this.containerEl.prepend(this.nav.containerEl);
    this.searchButtonEl = this.nav.addButton('lucide-search', STRINGS.showSearch, () => this.setSearchShown(!this.state.showSearch, true));
    this.collapseButtonEl = this.nav.addButton('lucide-chevrons-down-up', STRINGS.collapseAll, () => this.toggleCollapseAll());
    this.nav.addSearch(STRINGS.searchPlaceholder, (query) => {
      this.state.searchQuery = query;
      this.render(true);
      this.requestSave();
    });
    this.nav.onSearchDismiss = () => this.setSearchShown(false, false);

    this.contentEl.addClass('node-insert-event');
    this.treeEl = this.contentEl.createDiv();
    this.treeEl.setAttribute('role', 'tree');
    this.treeEl.setAttribute('aria-label', STRINGS.name);
    this.emptyEl = this.contentEl.createDiv({ cls: 'pane-empty' });
    this.emptyEl.hide();

    this.follower = new NoteFollower(this.app, this, {
      onFile: (file) => void this.loadFile(file),
      onText: (_file, text) => {
        // Parsing a long note on every pause in typing is wasted on a pane nobody sees.
        if (this.containerEl.offsetParent === null) this.unseenText = text;
        else this.setOutline(text);
      },
    });
  }

  getViewType(): string {
    return OUTLINE_VIEW_TYPE;
  }

  getDisplayText(): string {
    const file = this.follower.file;
    return file ? STRINGS.titleOf(file.basename) : STRINGS.name;
  }

  getState(): Record<string, unknown> {
    return { ...this.state };
  }

  async setState(state: unknown, result: O.ViewStateResult): Promise<void> {
    if (state && typeof state === 'object') {
      const input = state as Partial<OutlineState>;
      if (typeof input.followCursor === 'boolean') this.state.followCursor = input.followCursor;
      if (typeof input.searchQuery === 'string') this.state.searchQuery = input.searchQuery;
      if (typeof input.showSearch === 'boolean') this.state.showSearch = input.showSearch;
      this.nav.search?.setValue(this.state.searchQuery);
      this.setSearchShown(this.state.showSearch, false);
      this.render(true);
    }
    await super.setState(state, result);
  }

  protected async onOpen(): Promise<void> {
    this.register(enableTreeKeyboard(this.contentEl));
    this.registerDomEvent(this.treeEl, 'click', (evt) => this.onClick(evt));
    this.registerDomEvent(this.treeEl, 'contextmenu', (evt) => this.onContextMenu(evt));
    this.register(onLongPress(this.treeEl, '.tree-item-self', (target, point) => this.showMenu(target, point)));
    this.registerDomEvent(this.treeEl, 'keydown', (evt) => this.onKeydown(evt));
    this.registerDomEvent(this.treeEl, 'dragstart', (evt) => this.onDragStart(evt));
    this.registerDomEvent(this.treeEl, 'dragover', (evt) => this.onDragOver(evt));
    this.registerDomEvent(this.treeEl, 'dragleave', () => this.clearDropMark());
    this.registerDomEvent(this.treeEl, 'drop', (evt) => this.onDrop(evt));
    this.registerDomEvent(this.treeEl, 'dragend', () => {
      this.dragIndex = -1;
      this.clearDropMark();
    });
    this.registerEvent(
      asInternal(this.app).workspace.on('markdown-scroll', (view) => {
        if (view instanceof MarkdownView && view.file === this.follower.file) this.requestActiveUpdate();
      }),
    );
    // The mode of the note changed (editing ↔ reading): the scroll position is measured anew.
    this.registerEvent(this.app.workspace.on('layout-change', () => this.requestActiveUpdate()));
    this.register(() => {
      if (this.scrollFrame !== null) cancelAnimationFrame(this.scrollFrame);
    });
    this.follower.start();
  }

  /** The leaf calls this when the pane comes on show (its tab is selected, its drawer opens). */
  onResize(): void {
    const text = this.unseenText;
    if (text === null) return;
    this.unseenText = null;
    this.setOutline(text);
    this.updateActive();
  }

  // --- Data -----------------------------------------------------------------------------------------

  private async loadFile(file: O.TFile | null): Promise<void> {
    const generation = ++this.generation;
    this.unseenText = null;
    (this.leaf as O.WorkspaceLeaf & { updateHeader?(): void }).updateHeader?.();
    if (!file || file.extension !== 'md') {
      this.signature = null;
      this.headings = [];
      this.render(true);
      return;
    }
    let text: string;
    try {
      text = await readLiveText(this.app, file);
    } catch {
      text = '';
    }
    // The active note changed again while this one was being read.
    if (generation !== this.generation) return;
    this.signature = null;
    this.activeIndex = -1;
    this.picked = null;
    this.setOutline(text);
    this.updateActive();
  }

  private setOutline(text: string): void {
    const { headings, leadLine } = parseOutline(text);
    this.leadLine = leadLine;
    this.setHeadings(headings);
  }

  private setHeadings(headings: OutlineHeading[]): void {
    const signature = outlineSignature(headings);
    this.headings = headings;
    this.keys = headingKeys(headings);
    // Typing below a heading moves lines and nothing else: the rows stay exactly as they are.
    if (signature === this.signature) return;
    this.signature = signature;
    this.picked = null;
    this.render(false);
    this.updateActive();
  }

  // --- Rendering ------------------------------------------------------------------------------------

  private render(force: boolean): void {
    if (force) this.signature = outlineSignature(this.headings);
    const scrollTop = this.contentEl.scrollTop;
    const focusedIndex = this.focusedIndex();
    this.treeEl.empty();
    this.rows.clear();
    const file = this.follower.file;
    const query = this.state.showSearch ? this.state.searchQuery : '';
    const nodes = filterOutline(buildOutline(this.headings), query, (heading) => inlineToPlain(heading.heading));
    // Structure parity with the reference: a sizing element leads the rows.
    const sizer = this.treeEl.createDiv();
    sizer.style.cssText = 'width: 1px; height: 0.1px; margin-bottom: 0px;';
    const filtering = query.trim() !== '';
    const build = (parent: HTMLElement, node: OutlineNode): void => {
      const key = this.keys[node.index] ?? '';
      const collapsible = node.children.length > 0;
      const collapsed = collapsible && !filtering && this.collapsed.has(key);
      const text = inlineToPlain(node.heading.heading) || STRINGS.emptyHeading;
      const item = createTreeItem(parent, { collapsible, collapsed, draggable: !filtering, text });
      item.selfEl.dataset.index = String(node.index);
      item.selfEl.setAttribute('role', 'treeitem');
      item.selfEl.setAttribute('aria-level', String(node.heading.level));
      item.innerEl.setAttribute('dir', 'auto');
      this.rows.set(node.index, { item, index: node.index });
      if (item.childrenEl) for (const child of node.children) build(item.childrenEl, child);
    };
    for (const node of nodes) build(this.treeEl, node);

    let message = '';
    if (!file || file.extension !== 'md') message = STRINGS.noFile;
    else if (this.headings.length === 0) message = STRINGS.noHeadings;
    else if (nodes.length === 0) message = STRINGS.noMatches;
    this.emptyEl.setText(message);
    this.emptyEl.toggle(message !== '');
    this.treeEl.toggle(message === '');

    this.markActive();
    refreshTreeTabStop(this.contentEl);
    this.updateCollapseButton();
    this.contentEl.scrollTop = scrollTop;
    if (focusedIndex !== -1) this.rows.get(focusedIndex)?.item.selfEl.focus({ preventScroll: true });
  }

  private focusedIndex(): number {
    const active = this.containerEl.ownerDocument.activeElement;
    if (!(active instanceof HTMLElement) || !this.treeEl.contains(active)) return -1;
    const index = active.closest<HTMLElement>('.tree-item-self')?.dataset.index;
    return index === undefined ? -1 : Number(index);
  }

  private setSearchShown(shown: boolean, focus: boolean): void {
    const changed = this.state.showSearch !== shown;
    this.state.showSearch = shown;
    this.nav.setSearchVisible(shown, focus);
    NavHeader.setPressed(this.searchButtonEl, shown);
    if (changed) {
      this.render(true);
      this.requestSave();
      if (!shown && focus === false && this.containerEl.contains(this.containerEl.ownerDocument.activeElement)) this.searchButtonEl.focus();
    }
  }

  private requestSave(): void {
    this.app.workspace.requestSaveLayout();
  }

  // --- Folding --------------------------------------------------------------------------------------

  private parentKeys(): string[] {
    const keys: string[] = [];
    const visit = (node: OutlineNode): void => {
      if (node.children.length === 0) return;
      keys.push(this.keys[node.index] ?? '');
      node.children.forEach(visit);
    };
    buildOutline(this.headings).forEach(visit);
    return keys;
  }

  private allCollapsed(): boolean {
    const parents = this.parentKeys();
    return parents.length > 0 && parents.every((key) => this.collapsed.has(key));
  }

  private updateCollapseButton(): void {
    const all = this.allCollapsed();
    NavHeader.relabel(this.collapseButtonEl, all ? 'lucide-chevrons-up-down' : 'lucide-chevrons-down-up', all ? STRINGS.expandAll : STRINGS.collapseAll);
    this.collapseButtonEl.setAttribute('aria-disabled', String(this.parentKeys().length === 0));
  }

  private toggleCollapseAll(): void {
    const parents = this.parentKeys();
    if (this.allCollapsed()) this.collapsed.clear();
    else for (const key of parents) this.collapsed.add(key);
    this.render(true);
  }

  private toggleCollapsed(index: number): void {
    const row = this.rows.get(index);
    const key = this.keys[index];
    if (!row || key === undefined || !row.item.collapseEl) return;
    const collapsed = !this.collapsed.has(key);
    if (collapsed) this.collapsed.add(key);
    else this.collapsed.delete(key);
    setTreeItemCollapsed(row.item, collapsed);
    this.updateCollapseButton();
    this.markActive();
    refreshTreeTabStop(this.contentEl);
    row.item.selfEl.setAttribute('tabindex', '0');
  }

  // --- The current heading --------------------------------------------------------------------------

  private requestActiveUpdate(): void {
    if (this.scrollFrame !== null) return;
    this.scrollFrame = requestAnimationFrame(() => {
      this.scrollFrame = null;
      this.updateActive();
    });
  }

  private updateActive(): void {
    const file = this.follower.file;
    const view = file ? findMarkdownView(this.app, file) : null;
    let index = -1;
    if (view) {
      const mode = view.currentMode as O.MarkdownSubView & { getScroll?(): number };
      let scroll = 0;
      try {
        scroll = mode.getScroll?.() ?? 0;
      } catch {
        scroll = 0;
      }
      const picked = this.picked;
      if (picked) {
        if (picked.scroll === null || Date.now() < picked.settleUntil) {
          // Still the jump itself.
          picked.scroll = scroll;
          return;
        }
        if (Math.abs(scroll - picked.scroll) < 0.75) return;
        this.picked = null;
      }
      // A heading a hair below the top edge still counts as the one being read.
      index = currentHeadingIndex(this.headings, Math.floor(scroll + 0.05));
      // A note that opens with a heading is in that heading from the very top, properties included.
      const first = this.headings[0];
      if (index === -1 && first && first.line <= this.leadLine) index = 0;
    }
    this.setActive(index, true);
  }

  private setActive(index: number, reveal: boolean): void {
    if (index === this.activeIndex) return;
    this.activeIndex = index;
    this.markActive();
    if (!reveal) return;
    // Keep the highlighted row in sight, unless the reader is busy in the outline itself.
    const el = this.shownRowFor(index);
    if (el && !this.containerEl.matches(':hover') && !this.containerEl.contains(this.containerEl.ownerDocument.activeElement)) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }

  /** The row that stands for heading `index` on screen: its own, or the nearest folded ancestor's. */
  private shownRowFor(index: number): HTMLElement | null {
    let el = this.rows.get(index)?.item.selfEl ?? null;
    while (el) {
      const folded: HTMLElement | null = el.parentElement?.parentElement?.closest<HTMLElement>('.tree-item.is-collapsed') ?? null;
      if (!folded || !this.treeEl.contains(folded)) return el;
      el = folded.querySelector<HTMLElement>(':scope > .tree-item-self');
    }
    return null;
  }

  private markActive(): void {
    for (const el of Array.from(this.treeEl.querySelectorAll('.tree-item-self.is-active'))) {
      el.removeClass('is-active');
      el.removeAttribute('aria-current');
    }
    const el = this.shownRowFor(this.activeIndex);
    if (el) {
      el.addClass('is-active');
      el.setAttribute('aria-current', 'location');
    }
  }

  // --- Interaction ----------------------------------------------------------------------------------

  private indexOf(target: EventTarget | null): number {
    if (!(target instanceof Element)) return -1;
    const index = target.closest<HTMLElement>('.tree-item-self')?.dataset.index;
    return index === undefined ? -1 : Number(index);
  }

  private onClick(evt: MouseEvent): void {
    const index = this.indexOf(evt.target);
    if (index === -1) return;
    if (evt.target instanceof Element && evt.target.closest('.collapse-icon')) {
      evt.preventDefault();
      this.toggleCollapsed(index);
      return;
    }
    void this.openHeading(index);
  }

  /** Scrolls the note to the heading and, where the note is covered by the drawer, brings it back in view. */
  private async openHeading(index: number): Promise<void> {
    const file = this.follower.file;
    const heading = this.headings[index];
    if (!file || !heading) return;
    let leaf = findMarkdownLeaf(this.app, file);
    if (!leaf) {
      leaf = this.app.workspace.getLeaf(false);
      await leaf.openFile(file);
    }
    const view = leaf.view;
    this.picked = { index, scroll: null, settleUntil: Date.now() + 500 };
    this.setActive(index, false);
    if (view instanceof MarkdownView) {
      // Cursor and flash first, then the heading goes to the top edge like a jump to an anchor.
      view.setEphemeralState({ line: heading.line });
      const mode = view.currentMode as O.MarkdownSubView & { applyScroll?(scroll: number): void };
      mode.applyScroll?.(heading.line);
    }
    const phone = this.containerEl.ownerDocument.body.classList.contains('is-phone');
    // On the phone the drawer lies over the note: picking a heading is leaving the drawer.
    if (phone) this.app.workspace.setActiveLeaf(leaf, { focus: true });
  }

  private onKeydown(evt: KeyboardEvent): void {
    if (!evt.altKey || evt.ctrlKey || evt.metaKey || (evt.key !== 'ArrowUp' && evt.key !== 'ArrowDown')) return;
    const index = this.indexOf(evt.target);
    if (index === -1) return;
    evt.preventDefault();
    evt.stopPropagation();
    void this.moveBySibling(index, evt.key === 'ArrowUp' ? -1 : 1);
  }

  private onContextMenu(evt: MouseEvent): void {
    const row = evt.target instanceof Element ? evt.target.closest<HTMLElement>('.tree-item-self') : null;
    if (!row) return;
    evt.preventDefault();
    this.showMenu(row, { x: evt.clientX, y: evt.clientY });
  }

  private showMenu(row: HTMLElement, point: { x: number; y: number }): void {
    const index = Number(row.dataset.index ?? -1);
    if (!this.headings[index]) return;
    const menu = new Menu();
    const up = siblingIndex(this.headings, index, -1);
    const down = siblingIndex(this.headings, index, 1);
    menu.addItem((item) => item.setTitle(STRINGS.goToHeading).setIcon('lucide-arrow-up-right').onClick(() => void this.openHeading(index)));
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle(STRINGS.moveUp)
        .setIcon('lucide-arrow-up')
        .setDisabled(up === -1)
        .onClick(() => void this.moveBySibling(index, -1)),
    );
    menu.addItem((item) =>
      item
        .setTitle(STRINGS.moveDown)
        .setIcon('lucide-arrow-down')
        .setDisabled(down === -1)
        .onClick(() => void this.moveBySibling(index, 1)),
    );
    menu.showAtPosition(point);
  }

  // --- Moving sections ------------------------------------------------------------------------------

  private async moveBySibling(index: number, direction: -1 | 1): Promise<void> {
    const sibling = siblingIndex(this.headings, index, direction);
    if (sibling === -1) return;
    await this.move(index, sibling, direction === -1 ? 'before' : 'after');
  }

  private async move(index: number, target: number, where: 'before' | 'after'): Promise<void> {
    const file = this.follower.file;
    if (!file) return;
    const key = this.keys[index];
    const changed = await editNoteText(this.app, file, (text) => {
      // The pane's lines may be a keystroke behind: move by what the text says right now.
      const headings = headingsOfText(text);
      if (outlineSignature(headings) !== outlineSignature(this.headings)) return null;
      return moveSection(text, headings, index, target, where);
    });
    if (!changed) return;
    const text = await readLiveText(this.app, file);
    this.setOutline(text);
    // The moved heading keeps the keyboard, so it can be moved on.
    const moved = key === undefined ? -1 : this.keys.indexOf(key);
    if (moved !== -1) this.rows.get(moved)?.item.selfEl.focus({ preventScroll: true });
  }

  private onDragStart(evt: DragEvent): void {
    const index = this.indexOf(evt.target);
    if (index === -1 || !evt.dataTransfer) return;
    this.dragIndex = index;
    evt.dataTransfer.effectAllowed = 'move';
    evt.dataTransfer.setData('text/plain', inlineToPlain(this.headings[index]?.heading ?? ''));
  }

  private dropTarget(evt: DragEvent): { index: number; where: 'before' | 'after'; row: HTMLElement } | null {
    if (this.dragIndex === -1) return null;
    const row = evt.target instanceof Element ? evt.target.closest<HTMLElement>('.tree-item-self') : null;
    if (!row) return null;
    const index = Number(row.dataset.index ?? -1);
    if (!canMoveSection(this.headings, this.dragIndex, index)) return null;
    const rect = row.getBoundingClientRect();
    const where = evt.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    return { index, where, row };
  }

  private clearDropMark(): void {
    for (const el of Array.from(this.treeEl.querySelectorAll('.mod-drop-before, .mod-drop-after'))) {
      el.removeClasses(['mod-drop-before', 'mod-drop-after']);
    }
  }

  private onDragOver(evt: DragEvent): void {
    const target = this.dropTarget(evt);
    this.clearDropMark();
    if (!target) return;
    evt.preventDefault();
    if (evt.dataTransfer) evt.dataTransfer.dropEffect = 'move';
    target.row.addClass(target.where === 'before' ? 'mod-drop-before' : 'mod-drop-after');
  }

  private onDrop(evt: DragEvent): void {
    const target = this.dropTarget(evt);
    const from = this.dragIndex;
    this.dragIndex = -1;
    this.clearDropMark();
    if (!target) return;
    evt.preventDefault();
    void this.move(from, target.index, target.where);
  }
}
