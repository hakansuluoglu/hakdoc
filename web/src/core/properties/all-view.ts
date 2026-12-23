// The "all properties" pane (design/compat/dom-and-css.md §4.4): every property used in the vault
// with its type and the number of notes that have it. A property can be given another type and be
// renamed in every note at once.
import type * as O from 'obsidian';
import { ButtonComponent, ItemView, Keymap, Menu, Modal, Notice, Setting, TFile, debounce } from '@obsidian';
import { asInternal, type PropertyTypeWidget, type VaultPropertyInfo } from '@obsidian/internal';
import { editNoteText } from '../backlink/kit/active-note';
import { NavHeader } from '../backlink/kit/nav-header';
import { compareNames, showChoiceMenu } from '../backlink/kit/sort';
import { createTreeItem, enableTreeKeyboard, refreshTreeTabStop } from '../backlink/kit/tree';
import { invalidPropertyName, renamePropertyInText } from './rename';
import { STRINGS, type PropertySortOrder } from './strings';

export const ALL_PROPERTIES_VIEW_TYPE = 'all-properties';

const SORT_ORDERS: PropertySortOrder[] = ['alphabetical', 'alphabeticalReverse', 'frequency', 'frequencyReverse'];
/** Types a person can give a property (vault-format §1.8). */
const ASSIGNABLE_TYPES = ['text', 'multitext', 'number', 'checkbox', 'date', 'datetime'];

interface AllPropertiesState {
  sortOrder: PropertySortOrder;
  showSearch: boolean;
  searchQuery: string;
}

interface SearchPlugin {
  openGlobalSearch?(query: string): void;
  getGlobalSearchQuery?(): string;
}

export function sortProperties(infos: VaultPropertyInfo[], order: PropertySortOrder): VaultPropertyInfo[] {
  const byName = (a: VaultPropertyInfo, b: VaultPropertyInfo): number => compareNames(a.name, b.name);
  const compare: Record<PropertySortOrder, (a: VaultPropertyInfo, b: VaultPropertyInfo) => number> = {
    alphabetical: byName,
    alphabeticalReverse: (a, b) => byName(b, a),
    frequency: (a, b) => b.occurrences - a.occurrences || byName(a, b),
    frequencyReverse: (a, b) => a.occurrences - b.occurrences || byName(a, b),
  };
  return infos.slice().sort(compare[order]);
}

class RenameModal extends Modal {
  private value: string;

  constructor(
    app: O.App,
    private info: VaultPropertyInfo,
    private onSubmit: (name: string) => void,
  ) {
    super(app);
    this.value = info.name;
  }

  onOpen(): void {
    this.titleEl.setText(STRINGS.renameTitle(this.info.name));
    let input: HTMLInputElement | null = null;
    const submit = (): void => {
      const name = this.value.trim();
      if (invalidPropertyName(name) || name === this.info.name) {
        input?.setCustomValidity(STRINGS.renameSame);
        input?.reportValidity();
        return;
      }
      this.close();
      this.onSubmit(name);
    };
    new Setting(this.contentEl)
      .setName(STRINGS.renameField)
      .setDesc(STRINGS.renameDesc(this.info.occurrences))
      .addText((text) => {
        input = text.inputEl;
        text.setValue(this.value).onChange((value) => {
          this.value = value;
          text.inputEl.setCustomValidity('');
        });
        text.inputEl.setAttribute('aria-label', STRINGS.renameField);
        text.inputEl.setAttribute('autocapitalize', 'none');
        text.inputEl.addEventListener('keydown', (evt) => {
          if (evt.key === 'Enter' && !evt.isComposing) {
            evt.preventDefault();
            submit();
          }
        });
        window.setTimeout(() => {
          text.inputEl.focus();
          text.inputEl.select();
        }, 0);
      });
    // The buttons sit in the dialog's own button row, as in every other dialog, not in a settings row.
    const buttons = this.modalEl.createDiv({ cls: 'modal-button-container' });
    new ButtonComponent(buttons).setButtonText(STRINGS.renameConfirm).setCta().onClick(submit);
    new ButtonComponent(buttons).setButtonText(STRINGS.cancel).onClick(() => this.close());
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class AllPropertiesView extends ItemView {
  private nav: NavHeader;
  private treeEl: HTMLElement;
  private emptyEl: HTMLElement;
  private searchButtonEl: HTMLElement;
  private state: AllPropertiesState = { sortOrder: 'frequency', showSearch: false, searchQuery: '' };
  private infos = new Map<string, VaultPropertyInfo>();
  private signature: string | null = null;
  private requestUpdate = debounce(() => this.update(false), 400, true);

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.icon = 'lucide-archive';
    this.navigation = false;
    this.nav = new NavHeader(this.containerEl);
    this.containerEl.prepend(this.nav.containerEl);
    const sortButtonEl = this.nav.addButton('lucide-arrow-up-narrow-wide', STRINGS.changeSort, (evt) => {
      showChoiceMenu(
        sortButtonEl,
        evt,
        SORT_ORDERS.map((value, index) => ({ value, label: STRINGS.sort[value], section: `sort-${index >> 1}` })),
        this.state.sortOrder,
        (sortOrder) => this.setOptions({ sortOrder }),
      );
    });
    sortButtonEl.setAttribute('aria-haspopup', 'menu');
    this.searchButtonEl = this.nav.addButton('lucide-search', STRINGS.showSearch, () => this.setOptions({ showSearch: !this.state.showSearch }, true));
    this.nav.addSearch(STRINGS.searchPlaceholder, (searchQuery) => this.setOptions({ searchQuery }));
    this.nav.onSearchDismiss = () => {
      this.setOptions({ showSearch: false });
      this.searchButtonEl.focus();
    };
    this.contentEl.addClass('node-insert-event');
    this.treeEl = this.contentEl.createDiv({ attr: { role: 'list', 'aria-label': STRINGS.allProperties } });
    this.emptyEl = this.contentEl.createDiv({ cls: 'pane-empty' });
    this.emptyEl.hide();
    this.applyButtons();
  }

  getViewType(): string {
    return ALL_PROPERTIES_VIEW_TYPE;
  }

  getDisplayText(): string {
    return STRINGS.allProperties;
  }

  getState(): Record<string, unknown> {
    return { ...this.state };
  }

  async setState(state: unknown, result: O.ViewStateResult): Promise<void> {
    if (state && typeof state === 'object') {
      const input = state as Partial<AllPropertiesState>;
      if (typeof input.sortOrder === 'string' && (SORT_ORDERS as string[]).includes(input.sortOrder)) this.state.sortOrder = input.sortOrder;
      if (typeof input.showSearch === 'boolean') this.state.showSearch = input.showSearch;
      if (typeof input.searchQuery === 'string') this.state.searchQuery = input.searchQuery;
      this.nav.search?.setValue(this.state.searchQuery);
      this.applyButtons();
      this.update(true);
    }
    await super.setState(state, result);
  }

  protected async onOpen(): Promise<void> {
    const app = asInternal(this.app);
    this.register(enableTreeKeyboard(this.contentEl));
    this.registerDomEvent(this.treeEl, 'click', (evt) => this.onClick(evt));
    this.registerDomEvent(this.treeEl, 'contextmenu', (evt) => {
      const row = this.rowOf(evt.target);
      if (!row) return;
      evt.preventDefault();
      // The keyboard's menu key has no pointer position.
      const rect = row.getBoundingClientRect();
      const point = evt.clientX === 0 && evt.clientY === 0 ? { x: rect.left + 16, y: rect.bottom } : { x: evt.clientX, y: evt.clientY };
      this.showMenu(row, point);
    });
    // Touch: the shell turns a long press into a `contextmenu` event, so the listener above serves both.
    this.registerEvent(app.metadataCache.on('changed', () => this.requestUpdate()));
    this.registerEvent(app.metadataCache.on('deleted', () => this.requestUpdate()));
    this.registerEvent(app.metadataCache.on('resolved', () => this.requestUpdate()));
    this.registerEvent(app.metadataTypeManager.on('changed', () => this.requestUpdate()));
    this.register(() => this.requestUpdate.cancel());
    this.update(true);
  }

  private setOptions(change: Partial<AllPropertiesState>, focusSearch: boolean = false): void {
    this.state = { ...this.state, ...change };
    this.applyButtons(focusSearch);
    this.update(true);
    this.app.workspace.requestSaveLayout();
  }

  private applyButtons(focusSearch: boolean = false): void {
    NavHeader.setPressed(this.searchButtonEl, this.state.showSearch);
    this.nav.setSearchVisible(this.state.showSearch, focusSearch && this.state.showSearch);
  }

  // --- Data and rendering ---------------------------------------------------------------------------

  private widget(type: string): PropertyTypeWidget | undefined {
    return asInternal(this.app).metadataTypeManager.registeredTypeWidgets[type];
  }

  private typeName(type: string): string {
    return this.widget(type)?.name?.() ?? STRINGS.typeFallback[type] ?? type;
  }

  private update(force: boolean): void {
    const all = Object.values(asInternal(this.app).metadataCache.getAllPropertyInfos());
    const query = this.state.showSearch ? this.state.searchQuery.trim().toLocaleLowerCase() : '';
    const shown = sortProperties(query === '' ? all : all.filter((info) => info.name.toLocaleLowerCase().includes(query)), this.state.sortOrder);
    const signature = shown.map((info) => `${info.name}\u0001${info.widget}\u0001${info.occurrences}`).join('\u0002');
    if (!force && signature === this.signature) return;
    this.signature = signature;
    const scrollTop = this.contentEl.scrollTop;
    const active = this.containerEl.ownerDocument.activeElement;
    const focused = active instanceof HTMLElement && this.treeEl.contains(active) ? (active.closest<HTMLElement>('.tree-item-self')?.dataset.property ?? null) : null;
    this.treeEl.empty();
    this.infos.clear();
    const sizer = this.treeEl.createDiv();
    sizer.style.cssText = 'width: 1px; height: 0.1px; margin-bottom: 0px;';
    let focusEl: HTMLElement | null = null;
    for (const info of shown) {
      const key = info.name.toLowerCase();
      this.infos.set(key, info);
      const item = createTreeItem(this.treeEl, { selfCls: 'tappable', icon: this.widget(info.widget)?.icon ?? 'lucide-text', flair: String(info.occurrences) });
      item.el.setAttribute('role', 'listitem');
      item.selfEl.dataset.property = key;
      item.selfEl.setAttribute('aria-label', STRINGS.rowLabel(info.name, this.typeName(info.widget), info.occurrences));
      item.selfEl.setAttribute('aria-haspopup', 'menu');
      item.innerEl.createDiv({ cls: 'tree-item-inner-text', text: info.name, attr: { dir: 'auto' } });
      if (key === focused) focusEl = item.selfEl;
    }
    const message = shown.length > 0 ? '' : query !== '' ? STRINGS.noMatches : STRINGS.noProperties;
    this.emptyEl.setText(message);
    this.emptyEl.toggle(message !== '');
    this.treeEl.toggle(message === '');
    refreshTreeTabStop(this.contentEl);
    this.contentEl.scrollTop = scrollTop;
    focusEl?.focus({ preventScroll: true });
  }

  // --- Interaction ----------------------------------------------------------------------------------

  private rowOf(target: EventTarget | null): HTMLElement | null {
    return target instanceof Element ? target.closest<HTMLElement>('.tree-item-self') : null;
  }

  private onClick(evt: MouseEvent): void {
    const info = this.infos.get(this.rowOf(evt.target)?.dataset.property ?? '');
    if (info) this.openSearch(info, Keymap.isModifier(evt, 'Mod'));
  }

  private openSearch(info: VaultPropertyInfo, add: boolean): void {
    const search = asInternal(this.app).internalPlugins.getEnabledPluginById('global-search') as SearchPlugin | null;
    if (!search || typeof search.openGlobalSearch !== 'function') {
      new Notice(STRINGS.searchOff);
      return;
    }
    const term = /[\s:[\]"]/.test(info.name) ? `["${info.name.replace(/"/g, '\\"')}"]` : `[${info.name}]`;
    const current = add && typeof search.getGlobalSearchQuery === 'function' ? search.getGlobalSearchQuery().trim() : '';
    search.openGlobalSearch(current ? `${current} ${term}` : term);
  }

  private showMenu(row: HTMLElement, point: { x: number; y: number }): void {
    const info = this.infos.get(row.dataset.property ?? '');
    if (!info) return;
    const types = asInternal(this.app).metadataTypeManager;
    const menu = new Menu();
    menu.addItem((item) => item.setSection('open').setTitle(STRINGS.menuSearch).setIcon('lucide-search').onClick(() => this.openSearch(info, false)));
    // Reserved properties (tags, aliases, cssclasses) keep their type.
    const reserved = Object.values(types.registeredTypeWidgets).some((widget) => widget.reservedKeys?.includes(info.name.toLowerCase()));
    if (!reserved) {
      menu.addItem((item) => item.setSection('type').setTitle(STRINGS.menuType).setIsLabel(true));
      for (const type of ASSIGNABLE_TYPES) {
        menu.addItem((item) =>
          item
            .setSection('type')
            .setTitle(this.typeName(type))
            .setIcon(this.widget(type)?.icon ?? 'lucide-text')
            .setChecked(info.widget === type)
            .onClick(() => {
              void types.setType(info.name, type);
              this.update(true);
            }),
        );
      }
    }
    menu.addItem((item) =>
      item
        .setSection('action')
        .setTitle(STRINGS.menuRename)
        .setIcon('lucide-pencil')
        .onClick(() => new RenameModal(this.app, info, (name) => void this.rename(info, name)).open()),
    );
    this.app.workspace.trigger('property-menu', menu, [info.name], 'all-properties');
    menu.showAtPosition(point);
  }

  /** Renames the property in every note that has it. */
  private async rename(info: VaultPropertyInfo, name: string): Promise<void> {
    const app = asInternal(this.app);
    const wanted = info.name.toLowerCase();
    let renamed = 0;
    let skipped = 0;
    let failed = 0;
    for (const file of app.vault.getMarkdownFiles()) {
      const cache = app.metadataCache.getFileCache(file);
      const frontmatter = cache?.frontmatter;
      // Frontmatter the index could not read may still have the property: only its text can tell.
      const candidate = frontmatter ? Object.keys(frontmatter).some((key) => key.toLowerCase() === wanted) : cache?.sections?.[0]?.type === 'yaml';
      if (!candidate) continue;
      if (!(file instanceof TFile)) continue;
      try {
        let status = '';
        const changed = await editNoteText(this.app, file, (text) => {
          const outcome = renamePropertyInText(text, info.name, name);
          status = outcome.status;
          return outcome.status === 'renamed' ? outcome.text : null;
        });
        if (changed) renamed++;
        else if (status === 'conflict') skipped++;
        else if (status === 'unreadable') failed++;
      } catch (error) {
        console.error(error);
        failed++;
      }
    }
    // The type the property was given moves to its new name.
    const assigned = app.metadataTypeManager.getAssignedWidget(info.name);
    if (assigned && renamed > 0) {
      if (name.toLowerCase() === wanted) {
        // One assignment serves every case of a name: only the case it is stored under changes.
        void app.metadataTypeManager.unsetType(info.name);
        void app.metadataTypeManager.setType(name, assigned);
      } else {
        void app.metadataTypeManager.setType(name, assigned);
        if (skipped === 0 && failed === 0) void app.metadataTypeManager.unsetType(info.name);
      }
    }
    const parts = [STRINGS.renameDone(renamed)];
    if (skipped > 0) parts.push(STRINGS.renameSkipped(skipped, name));
    if (failed > 0) parts.push(STRINGS.renameFailed(failed));
    new Notice(parts.join(' '));
    this.requestUpdate();
  }
}
