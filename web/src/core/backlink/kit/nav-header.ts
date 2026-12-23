// The toolbar on top of a sidebar pane: `.nav-header > .nav-buttons-container` plus the optional
// filter box (design/compat/dom-and-css.md §4.1, reused by §4.3 and §4.4).
import { SearchComponent, setIcon, setTooltip } from '@obsidian';
import { asButton } from './tree';

export class NavHeader {
  containerEl: HTMLElement;
  buttonsEl: HTMLElement;
  search: SearchComponent | null = null;
  private searchVisible = false;

  constructor(parent: HTMLElement) {
    this.containerEl = parent.createDiv({ cls: 'nav-header' });
    this.buttonsEl = this.containerEl.createDiv({ cls: 'nav-buttons-container' });
  }

  /** `div.clickable-icon.nav-action-button[aria-label]`; `.is-active` is the caller's to toggle. */
  addButton(icon: string, label: string, onClick: (evt: MouseEvent) => void): HTMLElement {
    const el = this.buttonsEl.createDiv({ cls: 'clickable-icon nav-action-button' });
    asButton(el, label);
    setTooltip(el, label);
    setIcon(el, icon);
    el.addEventListener('click', (evt) => onClick(evt));
    return el;
  }

  /** A toggle: `.is-active` and `aria-pressed` follow `pressed`. */
  static setPressed(button: HTMLElement, pressed: boolean): void {
    button.toggleClass('is-active', pressed);
    button.setAttribute('aria-pressed', String(pressed));
  }

  /** Relabels a button whose meaning flips (collapse all / expand all). */
  static relabel(button: HTMLElement, icon: string, label: string): void {
    setIcon(button, icon);
    setTooltip(button, label);
    button.setAttribute('aria-label', label);
  }

  /** Creates the filter box, hidden until {@link setSearchVisible} shows it. */
  addSearch(placeholder: string, onChange: (query: string) => void): SearchComponent {
    const search = new SearchComponent(this.containerEl);
    search.setPlaceholder(placeholder);
    search.inputEl.setAttribute('aria-label', placeholder);
    search.containerEl.style.display = 'none';
    search.onChange((value) => onChange(value));
    // Escape first empties the box, then puts it away.
    search.inputEl.addEventListener('keydown', (evt) => {
      if (evt.key !== 'Escape' || evt.isComposing) return;
      evt.preventDefault();
      evt.stopPropagation();
      if (search.getValue() !== '') {
        search.setValue('');
        onChange('');
      } else {
        this.onSearchDismiss?.();
      }
    });
    this.search = search;
    return search;
  }

  /** Called when Escape is pressed in the empty filter box. */
  onSearchDismiss: (() => void) | null = null;

  setSearchVisible(visible: boolean, focus: boolean = false): void {
    if (!this.search) return;
    this.searchVisible = visible;
    this.search.containerEl.style.display = visible ? '' : 'none';
    if (visible && focus) this.search.inputEl.focus();
  }

  isSearchVisible(): boolean {
    return this.searchVisible;
  }
}
