import type * as O from 'obsidian';
import type * as I from '../internal';
import { Scope } from '../base/keymap';
import { prepareFuzzySearch, renderResults, sortSearchResults } from '../base/search';
import { setIcon } from '../icons/icons';
import { ConfirmationButton, type ConfirmationButtonOwner } from './components/buttons';
import { addClassList, keymapOf, makeButtonLike, overlayDocument, setContent } from './dom-util';
import { pushOverlay, removeOverlay } from './overlay-stack';
import { t } from './strings';
import { Chooser, renderInstructions } from './suggest';
import { trackKeyboardInset } from './viewport';

/** What was focused and selected when a modal opened, to be put back when it closes. */
interface FocusSnapshot {
  focusEl: HTMLElement | SVGElement | null;
  ranges: Range[];
}

/**
 * A dialog: `div.modal-container` > `.modal-bg` + `.modal` (close button, header with title,
 * content) [DC §7.1]. Everything is built in the constructor, detached; `open()` attaches the
 * container to `body`, one container per open modal, stacked in open order.
 */
export class Modal implements O.Modal, I.ModalInternal {
  app: O.App;
  scope: Scope;
  containerEl: HTMLElement;
  bgEl: HTMLElement;
  modalEl: HTMLElement;
  /** `div.modal-header-button`, the first child of `.modal`. */
  closeButtonEl: HTMLElement;
  headerEl: HTMLElement;
  titleEl: HTMLElement;
  contentEl: HTMLElement;
  shouldRestoreSelection: boolean;
  /** Whether the backdrop dims the app behind the modal (`mod-dim` on the container). */
  dimBackground: boolean;
  private closeCallback: (() => unknown) | null;
  private focusSnapshot: FocusSnapshot | null;

  constructor(app: O.App) {
    this.app = app;
    // No parent on purpose: while a dialog is open, keys it does not handle must not run app hotkeys behind it.
    this.scope = new Scope();
    this.shouldRestoreSelection = true;
    this.dimBackground = true;
    this.closeCallback = null;
    this.focusSnapshot = null;

    this.containerEl = createDiv('modal-container');
    this.bgEl = this.containerEl.createDiv('modal-bg');
    this.bgEl.style.opacity = '0.85';
    this.modalEl = this.containerEl.createDiv({ cls: 'modal', attr: { role: 'dialog', 'aria-modal': 'true', tabindex: '-1' } });
    // Both spellings of the close button: 1.15 renamed it, themes still style the old name [DC §14].
    this.closeButtonEl = this.modalEl.createDiv({
      cls: 'modal-header-button mod-raised clickable-icon modal-close-button',
      attr: { 'aria-label': t('close') },
    });
    setIcon(this.closeButtonEl, 'lucide-x');
    makeButtonLike(this.closeButtonEl);
    this.closeButtonEl.addEventListener('click', () => this.close());
    this.headerEl = this.modalEl.createDiv('modal-header');
    this.titleEl = this.headerEl.createDiv('modal-title');
    this.contentEl = this.modalEl.createDiv('modal-content');

    this.scope.register([], 'Escape', () => {
      this.close();
      return false;
    });
    // Tab stays inside the dialog.
    this.scope.setTabFocusContainerEl(this.containerEl);

    // A press on the backdrop closes. A drag that starts inside the dialog and ends outside (text
    // selection) produces a click on the container too, hence the check where the press began.
    let pressedOutside = false;
    const isBackdrop = (target: EventTarget | null): boolean => target === this.bgEl || target === this.containerEl;
    this.containerEl.addEventListener('pointerdown', (evt) => {
      pressedOutside = isBackdrop(evt.target);
    });
    this.containerEl.addEventListener('click', (evt) => {
      if (pressedOutside && isBackdrop(evt.target)) this.close();
      pressedOutside = false;
    });
  }

  open(): void {
    if (this.containerEl.parentNode) return;
    const doc = overlayDocument();
    this.focusSnapshot = captureFocus(doc, this.shouldRestoreSelection);
    this.containerEl.toggleClass('mod-dim', this.dimBackground);
    doc.body.appendChild(this.containerEl);
    keymapOf(this.app)?.pushScope(this.scope);
    pushOverlay(this);
    if (doc.defaultView) trackKeyboardInset(doc.defaultView);
    try {
      const result = this.onOpen();
      if (result && typeof result.then === 'function') result.then(undefined, (error: unknown) => console.error(error));
    } finally {
      // Focus moves into the dialog unless `onOpen` already put it there, so typing never reaches
      // what is behind and Tab starts at the top.
      const focused = doc.activeElement;
      if (this.containerEl.parentNode && !(focused && this.containerEl.contains(focused))) this.modalEl.focus({ preventScroll: true });
    }
  }

  onHistoryBack(): void {
    this.close();
  }

  close(): void {
    if (!this.containerEl.parentNode) return;
    // Focus goes back to where it was only if this dialog still holds it. A modal closed from
    // underneath another one (a plugin closing the settings behind its own dialog) must not pull
    // the focus out of the one on top.
    const doc = this.containerEl.ownerDocument;
    const active = doc.activeElement;
    // Any element inside counts, also one that is not HTML (a link in a diagram).
    const within = !!active && active !== doc.body && this.containerEl.contains(active);
    let holdsFocus = !active || active === doc.body || within;
    // A field that is removed while focused gets no `blur` in Safari or Firefox: whatever hangs on
    // it (a suggestion list, a value saved on leaving the field) would stay as it was.
    if (within) {
      (active as HTMLElement | SVGElement).blur?.();
      // The field's own blur listener may have closed this dialog (inputs that close on leaving):
      // then everything below has been done once already.
      if (!this.containerEl.parentNode) return;
      // Or it opened another dialog, which now holds the focus and keeps it.
      const now = doc.activeElement;
      holdsFocus = !now || now === doc.body || this.containerEl.contains(now);
    }
    keymapOf(this.app)?.popScope(this.scope);
    removeOverlay(this);
    this.containerEl.detach();
    const snapshot = this.focusSnapshot;
    this.focusSnapshot = null;
    if (snapshot && holdsFocus) restoreFocus(snapshot, this.shouldRestoreSelection);
    try {
      this.onClose();
    } finally {
      void this.closeCallback?.();
    }
  }

  onOpen(): Promise<void> | void {}

  onClose(): void {}

  setTitle(title: string): this {
    this.titleEl.setText(title);
    return this;
  }

  setContent(content: string | DocumentFragment): this {
    setContent(this.contentEl, content);
    return this;
  }

  setCloseCallback(callback: () => any): this {
    this.closeCallback = callback;
    return this;
  }
}

function captureFocus(doc: Document, withSelection: boolean): FocusSnapshot {
  const active = doc.activeElement;
  // Not only HTML: a link inside a diagram is an SVG element and takes focus all the same.
  const focusEl = active && active !== doc.body && typeof (active as HTMLElement).focus === 'function' ? (active as HTMLElement | SVGElement) : null;
  const ranges: Range[] = [];
  const selection = withSelection ? doc.getSelection() : null;
  if (selection) {
    for (let i = 0; i < selection.rangeCount; i++) ranges.push(selection.getRangeAt(i).cloneRange());
  }
  return { focusEl, ranges };
}

function restoreFocus(snapshot: FocusSnapshot, withSelection: boolean): void {
  const { focusEl, ranges } = snapshot;
  if (focusEl && focusEl.isConnected) focusEl.focus({ preventScroll: true });
  if (!withSelection || ranges.length === 0) return;
  // Inputs keep their own selection; a range whose nodes were re-rendered meanwhile is stale.
  if (focusEl instanceof HTMLInputElement || focusEl instanceof HTMLTextAreaElement) return;
  if (!ranges.every((range) => range.startContainer.isConnected && range.endContainer.isConnected)) return;
  const selection = (focusEl?.ownerDocument ?? document).getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  for (const range of ranges) selection.addRange(range);
}

/**
 * Calls `onAssign` whenever code sets `inputEl.value`, through an own accessor over the native one.
 * Typing goes past the setter, so only assignments are seen.
 */
function trackAssignments(inputEl: HTMLInputElement, onAssign: () => void): void {
  let native: PropertyDescriptor | undefined;
  for (let proto = Object.getPrototypeOf(inputEl); proto && !native; proto = Object.getPrototypeOf(proto)) {
    native = Object.getOwnPropertyDescriptor(proto, 'value');
  }
  const { get, set } = native ?? {};
  if (!get || !set) return;
  Object.defineProperty(inputEl, 'value', {
    configurable: true,
    enumerable: native?.enumerable ?? false,
    get(this: HTMLInputElement): string {
      return get.call(this) as string;
    },
    set(this: HTMLInputElement, value: string) {
      set.call(this, value);
      onAssign();
    },
  });
}

/**
 * A prompt: `.prompt` replaces `.modal`, with an input on top and the suggestions below [DC §7.2].
 * The header and content elements of `Modal` still exist as fields but are not in the prompt.
 */
export abstract class SuggestModal<T> extends Modal implements O.SuggestModal<T> {
  limit: number;
  emptyStateText: string;
  inputEl: HTMLInputElement;
  resultContainerEl: HTMLElement;
  /** `div.prompt-input-container`. */
  promptInputContainerEl: HTMLElement;
  /** `div.prompt-input-cta`, empty by default. */
  ctaEl: HTMLElement;
  clearButtonEl: HTMLElement;
  /** `div.prompt-instructions`, created by `setInstructions`. */
  instructionsEl: HTMLElement | null;
  /** The list that renders the rows and owns the selection. */
  chooser: Chooser<T>;
  /** Bumped per query, so a slow async `getSuggestions` cannot overwrite a newer result. */
  private queryId: number;
  /** What the input held when the prompt was last closed; `null` before the first close. */
  private queryAtClose: string | null;
  /** Whether `inputEl.value` was assigned since the prompt was last closed (typing assigns nothing). */
  private assignedSinceClose: boolean;

  constructor(app: O.App) {
    super(app);
    this.limit = 100;
    this.emptyStateText = t('noResults');
    this.instructionsEl = null;
    this.queryId = 0;
    this.queryAtClose = null;
    this.assignedSinceClose = false;

    this.modalEl.empty();
    this.modalEl.removeClass('modal');
    this.modalEl.addClass('prompt');
    this.promptInputContainerEl = this.modalEl.createDiv('prompt-input-container mod-raised');
    this.inputEl = this.promptInputContainerEl.createEl('input', {
      cls: 'prompt-input',
      type: 'text',
      attr: { autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'done' },
    });
    trackAssignments(this.inputEl, () => (this.assignedSinceClose = true));
    this.ctaEl = this.promptInputContainerEl.createDiv('prompt-input-cta');
    this.clearButtonEl = this.promptInputContainerEl.createDiv({ cls: 'search-input-clear-button', attr: { 'aria-label': t('clearSearch') } });
    this.resultContainerEl = this.modalEl.createDiv('prompt-results');
    this.chooser = new Chooser<T>(this, this.resultContainerEl, this.scope);

    // Directly on the input: plugins dispatch non-bubbling `input` events on it to refresh the list.
    this.inputEl.addEventListener('input', () => this.updateSuggestions());
    this.clearButtonEl.addEventListener('click', () => {
      this.inputEl.value = '';
      this.inputEl.focus();
      this.updateSuggestions();
    });
    // Choosing a row with the pointer keeps the caret (and the phone keyboard) where it is.
    this.resultContainerEl.addEventListener('mousedown', (evt) => evt.preventDefault());
  }

  open(): void {
    const wasOpen = !!this.containerEl.parentNode;
    // A prompt that is opened again starts empty: plugins keep one instance and call `open()` every
    // time (Templater's template picker). A query the plugin put in while it was closed stays, also
    // one that equals the last query.
    if (!wasOpen && this.queryAtClose !== null && !this.assignedSinceClose) this.inputEl.value = '';
    this.queryAtClose = null;
    super.open();
    this.inputEl.focus();
    this.updateSuggestions();
  }

  close(): void {
    // Kept in the input until the next `open()`: `onChooseSuggestion` runs after the prompt has
    // closed and may still read what was typed.
    if (this.containerEl.parentNode) {
      this.queryAtClose = this.inputEl.value;
      this.assignedSinceClose = false;
    }
    super.close();
  }

  setPlaceholder(placeholder: string): void {
    this.inputEl.placeholder = placeholder;
  }

  setInstructions(instructions: O.Instruction[]): void {
    if (!this.instructionsEl) this.instructionsEl = this.modalEl.createDiv('prompt-instructions');
    renderInstructions(this.instructionsEl, instructions);
  }

  onNoSuggestion(): void {
    this.chooser.setSuggestions([]);
    this.chooser.addMessage(this.emptyStateText);
  }

  selectSuggestion(value: T, evt: MouseEvent | KeyboardEvent): void {
    // Closes first: `onClose` runs before `onChooseSuggestion`, an order plugins have adapted to.
    this.close();
    this.onChooseSuggestion(value, evt);
  }

  selectActiveSuggestion(evt: MouseEvent | KeyboardEvent): void {
    this.chooser.useSelectedItem(evt);
  }

  /** Asks `getSuggestions` for the current input and shows the answer. */
  updateSuggestions(): void {
    const id = ++this.queryId;
    const show = (values: T[] | null | undefined): void => {
      if (id !== this.queryId) return;
      if (!values || values.length === 0) {
        this.onNoSuggestion();
        return;
      }
      this.chooser.setSuggestions(this.limit > 0 ? values.slice(0, this.limit) : values);
    };
    const result = this.getSuggestions(this.inputEl.value);
    if (result && typeof (result as Promise<T[]>).then === 'function') {
      (result as Promise<T[]>).then(show, (error: unknown) => console.error(error));
    } else {
      show(result as T[]);
    }
  }

  abstract getSuggestions(query: string): T[] | Promise<T[]>;
  abstract renderSuggestion(value: T, el: HTMLElement): void;
  abstract onChooseSuggestion(item: T, evt: MouseEvent | KeyboardEvent): void;
}

export abstract class FuzzySuggestModal<T> extends SuggestModal<O.FuzzyMatch<T>> implements O.FuzzySuggestModal<T> {
  getSuggestions(query: string): O.FuzzyMatch<T>[] {
    const items = this.getItems();
    if (query.trim() === '') return items.map((item) => ({ item, match: { score: 0, matches: [] } }));
    const search = prepareFuzzySearch(query);
    const results: O.FuzzyMatch<T>[] = [];
    for (const item of items) {
      const match = search(this.getItemText(item));
      if (match) results.push({ item, match });
    }
    sortSearchResults(results);
    return results;
  }

  renderSuggestion(item: O.FuzzyMatch<T>, el: HTMLElement): void {
    renderResults(el, this.getItemText(item.item), item.match);
  }

  onChooseSuggestion(item: O.FuzzyMatch<T>, evt: MouseEvent | KeyboardEvent): void {
    this.onChooseItem(item.item, evt);
  }

  abstract getItems(): T[];
  abstract getItemText(item: T): string;
  abstract onChooseItem(item: T, evt: MouseEvent | KeyboardEvent): void;
}

/** A question with a row of answers: `.modal-container.mod-confirmation`, buttons in `.modal-button-container` [DC §7.1]. */
export class ConfirmationModal extends Modal implements O.ConfirmationModal, ConfirmationButtonOwner {
  buttonContainerEl: HTMLElement;
  /** The button `setInitialFocus()` marked last. */
  initialFocusEl: HTMLElement | null;

  constructor(app: O.App) {
    super(app);
    this.initialFocusEl = null;
    this.containerEl.addClass('mod-confirmation');
    this.buttonContainerEl = this.modalEl.createDiv('modal-button-container');
  }

  open(): void {
    super.open();
    // Enter then activates the marked button, or else the primary one.
    const target =
      this.initialFocusEl ??
      this.buttonContainerEl.querySelector<HTMLElement>('button.mod-cta') ??
      this.buttonContainerEl.querySelector<HTMLElement>('button:last-of-type');
    target?.focus({ preventScroll: true });
  }

  addClass(cls: string): this {
    addClassList(this.modalEl, cls);
    return this;
  }

  addCheckbox(label: string, cb: (value: boolean) => any | Promise<any>): this {
    const labelEl = this.buttonContainerEl.createEl('label', { cls: 'mod-checkbox' });
    const checkbox = labelEl.createEl('input', { type: 'checkbox' });
    labelEl.appendText(label);
    checkbox.addEventListener('change', () => void cb(checkbox.checked));
    return this;
  }

  addButton(cb: (btn: O.ConfirmationButton) => any): this {
    cb(new ConfirmationButton(this.buttonContainerEl, this));
    return this;
  }

  addCancelButton(text?: string): this {
    return this.addButton((button) => button.setButtonText(text ?? t('cancel')).setCancel());
  }
}
