import type * as O from 'obsidian';
import type * as I from '../internal';
import { Scope } from '../base/keymap';
import { isPhone, keymapOf, overlayDocument } from './dom-util';
import { pushOverlay, removeOverlay } from './overlay-stack';
import { VIEWPORT_MARGIN, clamp, viewportSize, type RectLike } from './position';
import { enableSheetDrag } from './sheet';
import { t } from './strings';

/**
 * The list behind every suggestion surface (`SuggestModal#chooser`, `PopoverSuggest#suggestions`):
 * renders one `div.suggestion-item` per value, keeps exactly one of them `is-selected`, and turns
 * arrow keys, Enter and the pointer into `owner.selectSuggestion(value, evt)` [DC §7.2-7.3].
 */
export class Chooser<T> implements I.SuggestChooser<T> {
  owner: O.ISuggestOwner<T>;
  containerEl: HTMLElement;
  /** The values on display, parallel to `suggestions`. */
  values: T[];
  /** The row elements. */
  suggestions: HTMLElement[];
  /** Index of the selected row. */
  selectedItem: number;

  constructor(owner: O.ISuggestOwner<T>, containerEl: HTMLElement, scope: O.Scope) {
    this.owner = owner;
    this.containerEl = containerEl;
    this.values = [];
    this.suggestions = [];
    this.selectedItem = 0;

    containerEl.setAttribute('role', 'listbox');
    containerEl.on('click', '.suggestion-item', (evt, el) => this.onSuggestionClick(evt, el));
    // The middle button gives no `click`; owners read it as "open in a new tab" (`Keymap.isModEvent`).
    containerEl.on('auxclick', '.suggestion-item', (evt, el) => {
      if (evt.button === 1) this.onSuggestionClick(evt, el);
    });
    // `mousemove`, not `mouseenter`: rows that scroll under a resting pointer must not steal the selection.
    containerEl.on('mousemove', '.suggestion-item', (evt, el) => this.onSuggestionMouseover(evt, el));

    // Registered once, here: owners (Kanban) unregister or replace these right after construction.
    scope.register([], 'ArrowUp', (evt) => {
      if (evt.isComposing) return;
      this.moveUp(evt);
      return false;
    });
    scope.register([], 'ArrowDown', (evt) => {
      if (evt.isComposing) return;
      this.moveDown(evt);
      return false;
    });
    scope.register([], 'Enter', (evt) => {
      if (evt.isComposing) return;
      this.useSelectedItem(evt);
      return false;
    });
  }

  setSuggestions(values: T[]): void {
    this.containerEl.empty();
    this.values = [];
    this.suggestions = [];
    for (const value of values ?? []) {
      const el = this.containerEl.createDiv({ cls: 'suggestion-item', attr: { role: 'option' } });
      try {
        this.owner.renderSuggestion(value, el);
      } catch (error) {
        // One row that fails to render must not take the list (and the keyboard handling) with it.
        console.error(error);
      }
      this.values.push(value);
      this.suggestions.push(el);
    }
    this.selectedItem = 0;
    this.setSelectedItem(0, null);
  }

  /** Shows a line of text instead of rows (`div.suggestion-empty`). */
  addMessage(text: string): HTMLElement {
    return this.containerEl.createDiv({ cls: 'suggestion-empty', text });
  }

  /** Selects a row; the index wraps around. A keyboard event also scrolls the row into view. */
  setSelectedItem(index: number, evt: Event | null): void {
    const count = this.suggestions.length;
    if (count === 0) {
      this.selectedItem = 0;
      return;
    }
    const next = ((index % count) + count) % count;
    const previous = this.suggestions[this.selectedItem];
    previous?.removeClass('is-selected');
    previous?.removeAttribute('aria-selected');
    this.selectedItem = next;
    const el = this.suggestions[next] as HTMLElement;
    el.addClass('is-selected');
    el.setAttribute('aria-selected', 'true');
    if (evt && evt.type.startsWith('key')) el.scrollIntoView({ block: 'nearest' });
  }

  moveUp(evt: KeyboardEvent): void {
    this.setSelectedItem(this.selectedItem - 1, evt);
  }

  moveDown(evt: KeyboardEvent): void {
    this.setSelectedItem(this.selectedItem + 1, evt);
  }

  /** Hands the selected value to the owner. Returns whether there was one. */
  useSelectedItem(evt: MouseEvent | KeyboardEvent): boolean {
    if (this.selectedItem < 0 || this.selectedItem >= this.values.length) return false;
    this.owner.selectSuggestion(this.values[this.selectedItem] as T, evt);
    return true;
  }

  onSuggestionClick(evt: MouseEvent, el: HTMLElement): void {
    evt.preventDefault();
    const index = this.suggestions.indexOf(el);
    if (index === -1) return;
    this.setSelectedItem(index, evt);
    this.useSelectedItem(evt);
  }

  onSuggestionMouseover(evt: MouseEvent, el: HTMLElement): void {
    const index = this.suggestions.indexOf(el);
    if (index !== -1 && index !== this.selectedItem) this.setSelectedItem(index, evt);
  }
}

/** Fills a `.prompt-instructions` element: one `.prompt-instruction` per entry (command span, purpose span) [DC §7.2]. */
export function renderInstructions(el: HTMLElement, instructions: O.Instruction[]): void {
  el.empty();
  for (const instruction of instructions ?? []) {
    const row = el.createDiv('prompt-instruction');
    row.createSpan({ cls: 'prompt-instruction-command', text: instruction.command });
    row.createSpan({ text: instruction.purpose });
  }
}

export abstract class PopoverSuggest<T> implements O.PopoverSuggest<T>, I.PopoverSuggestInternal<T> {
  app: O.App;
  scope: Scope;
  suggestEl: HTMLElement;
  suggestInnerEl: HTMLElement;
  suggestions: Chooser<T>;
  isOpen: boolean;
  private stopSheetDrag: (() => void) | null;

  constructor(app: O.App, scope?: O.Scope) {
    this.app = app;
    // A child of the given scope (the app scope by default): keys the popup does not use still reach hotkeys.
    this.scope = new Scope(scope ?? (app as Partial<O.App> | undefined)?.scope);
    this.suggestEl = createDiv('suggestion-container');
    this.suggestInnerEl = this.suggestEl.createDiv('suggestion');
    this.suggestions = new Chooser<T>(this, this.suggestInnerEl, this.scope);
    this.isOpen = false;
    this.stopSheetDrag = null;
    this.scope.register([], 'Escape', () => {
      this.close();
      return false;
    });
    // A press in the popup must not take the focus from the input or editor it belongs to.
    this.suggestEl.addEventListener('mousedown', (evt) => evt.preventDefault());
  }

  onHistoryBack(): void {
    this.close();
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    pushOverlay(this);
    keymapOf(this.app)?.pushScope(this.scope);
    this.applyProfile();
    overlayDocument().body.appendChild(this.suggestEl);
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    removeOverlay(this);
    keymapOf(this.app)?.popScope(this.scope);
    this.stopSheetDrag?.();
    this.stopSheetDrag = null;
    this.suggestEl.detach();
  }

  /**
   * Puts the popup under `rect`, or above it when there is no room below, inside the viewport.
   * On the phone profile the popup is a sheet docked to the bottom and takes no coordinates.
   */
  reposition(rect: DOMRect | RectLike, _dir?: unknown): void {
    const style = this.suggestEl.style;
    if (this.suggestEl.hasClass('mod-sheet')) {
      style.left = '';
      style.top = '';
      style.bottom = '';
      return;
    }
    const win = this.suggestEl.ownerDocument.defaultView ?? window;
    const viewport = viewportSize(win);
    const size = this.suggestEl.getBoundingClientRect();
    const fitsBelow = rect.bottom + size.height <= viewport.height - VIEWPORT_MARGIN;
    const fitsAbove = rect.top - size.height >= VIEWPORT_MARGIN;
    style.left = `${Math.round(clamp(rect.left, VIEWPORT_MARGIN, viewport.width - VIEWPORT_MARGIN - size.width))}px`;
    if (!fitsBelow && fitsAbove) {
      style.top = '';
      style.bottom = `${Math.round(win.innerHeight - rect.top)}px`;
    } else {
      style.bottom = '';
      style.top = `${Math.round(rect.bottom)}px`;
    }
  }

  /**
   * Shows key hints under the list: `div.prompt-instructions` inside the popup [DC §7.3]. Not on
   * `PopoverSuggest` in the typings (`EditorSuggest` declares it); it lives here so every popup
   * that wants the footer renders the same one.
   */
  setInstructions(instructions: O.Instruction[]): void {
    let el = this.suggestEl.querySelector<HTMLElement>(':scope > .prompt-instructions');
    if (!el) el = this.suggestEl.createDiv('prompt-instructions');
    renderInstructions(el, instructions);
  }

  /** Phone: a bottom sheet with a grabber that can be dragged down. Otherwise a floating popup. */
  private applyProfile(): void {
    const sheet = isPhone();
    this.suggestEl.toggleClass('mod-sheet', sheet);
    let grabber = this.suggestEl.querySelector<HTMLElement>(':scope > .menu-grabber');
    if (!sheet) {
      grabber?.remove();
      return;
    }
    if (!grabber) {
      grabber = createDiv({ cls: 'menu-grabber', attr: { 'aria-label': t('dismiss') } });
      this.suggestEl.prepend(grabber);
    }
    this.stopSheetDrag?.();
    this.stopSheetDrag = enableSheetDrag({
      sheetEl: this.suggestEl,
      handleEl: grabber,
      scrollEl: this.suggestInnerEl,
      onDismiss: () => this.close(),
    });
  }

  abstract renderSuggestion(value: T, el: HTMLElement): void;
  abstract selectSuggestion(value: T, evt: MouseEvent | KeyboardEvent): void;
}

export abstract class AbstractInputSuggest<T> extends PopoverSuggest<T> implements Omit<O.AbstractInputSuggest<T>, 'onSelect'> {
  limit: number;
  /** The `<input>` or contenteditable element the suggestions belong to. */
  textInputEl: HTMLInputElement | HTMLDivElement;
  private selectCallback: ((value: T, evt: MouseEvent | KeyboardEvent) => unknown) | null;
  /** Bumped on every query and on close, so a late async result is dropped. */
  private queryId: number;
  private stopFollowing: (() => void) | null;

  constructor(app: O.App, textInputEl: HTMLInputElement | HTMLDivElement) {
    super(app);
    this.limit = 100;
    this.textInputEl = textInputEl;
    this.selectCallback = null;
    this.queryId = 0;
    this.stopFollowing = null;
    const update = (): void => this.onInputChange();
    // Directly on the element: plugins dispatch non-bubbling `input` events on it.
    textInputEl.addEventListener('input', update);
    textInputEl.addEventListener('focus', update);
    textInputEl.addEventListener('click', () => {
      if (!this.isOpen) update();
    });
    textInputEl.addEventListener('blur', (evt) => {
      const to = (evt as FocusEvent).relatedTarget;
      if (to instanceof Node && this.suggestEl.contains(to)) return;
      this.close();
    });
  }

  setValue(value: string): void {
    const el = this.textInputEl;
    if ('value' in el) (el as HTMLInputElement).value = value;
    else el.textContent = value;
  }

  getValue(): string {
    const el = this.textInputEl;
    return 'value' in el ? (el as HTMLInputElement).value : (el.textContent ?? '');
  }

  protected abstract getSuggestions(query: string): T[] | Promise<T[]>;

  selectSuggestion(value: T, evt: MouseEvent | KeyboardEvent): void {
    void this.selectCallback?.(value, evt);
  }

  onSelect(callback: (value: T, evt: MouseEvent | KeyboardEvent) => any): this {
    this.selectCallback = callback;
    return this;
  }

  open(): void {
    if (this.isOpen) return;
    super.open();
    const win = this.suggestEl.ownerDocument.defaultView ?? window;
    const doc = this.suggestEl.ownerDocument;
    const follow = (evt?: Event): void => {
      // The list scrolling inside the popup moves nothing the popup is anchored to.
      if (evt?.target instanceof Node && this.suggestEl.contains(evt.target)) return;
      if (!this.textInputEl.isConnected) this.close();
      else this.reposition(this.textInputEl.getBoundingClientRect());
    };
    const onPress = (evt: Event): void => {
      const target = evt.target;
      if (target instanceof Node && (this.suggestEl.contains(target) || this.textInputEl.contains(target))) return;
      this.close();
    };
    win.addEventListener('resize', follow);
    doc.addEventListener('scroll', follow, true);
    doc.addEventListener('pointerdown', onPress, true);
    this.stopFollowing = () => {
      win.removeEventListener('resize', follow);
      doc.removeEventListener('scroll', follow, true);
      doc.removeEventListener('pointerdown', onPress, true);
    };
  }

  close(): void {
    this.queryId++;
    this.stopFollowing?.();
    this.stopFollowing = null;
    super.close();
  }

  private onInputChange(): void {
    const id = ++this.queryId;
    let result: T[] | Promise<T[]>;
    try {
      result = this.getSuggestions(this.getValue());
    } catch (error) {
      console.error(error);
      return;
    }
    if (result && typeof (result as Promise<T[]>).then === 'function') {
      (result as Promise<T[]>).then(
        (values) => {
          if (id === this.queryId) this.showSuggestions(values);
        },
        (error: unknown) => console.error(error),
      );
    } else {
      this.showSuggestions(result as T[]);
    }
  }

  private showSuggestions(values: T[] | null | undefined): void {
    if (!values || values.length === 0 || !this.textInputEl.isConnected) {
      this.close();
      return;
    }
    this.suggestions.setSuggestions(this.limit > 0 ? values.slice(0, this.limit) : values);
    this.open();
    this.reposition(this.textInputEl.getBoundingClientRect());
  }
}
