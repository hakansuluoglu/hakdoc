// Editing a name in place: the label of the row becomes editable. Enter or leaving the field keeps
// the name, Escape drops the edit. A name that cannot be used never costs the user their text: the
// field stays open with what was typed and says what is wrong.
import { Notice } from '@obsidian';
import type { ExplorerItem } from './items';

export interface RenameHost {
  /** Id of the element that names the field for assistive technology. */
  labelId: string;
  /** Applies the name. Resolves with a sentence for the user when it cannot be used. */
  apply(item: ExplorerItem, name: string): Promise<string | null>;
  /** The text the field starts with. */
  editableName(item: ExplorerItem): string;
  /** Called once the edit is over, whichever way. `how` tells Enter from the other ways out. */
  done(item: ExplorerItem, how: 'enter' | 'blur' | 'escape', renamed: boolean): void;
}

export class InlineRename {
  item: ExplorerItem | null = null;
  private host: RenameHost;
  private busy = false;
  private cleanup: Array<() => void> = [];
  private problem: Notice | null = null;

  constructor(host: RenameHost) {
    this.host = host;
  }

  get active(): boolean {
    return this.item !== null;
  }

  /** Whether `target` is the field being edited (keys typed there are text, not commands). */
  owns(target: EventTarget | null): boolean {
    return !!this.item && target instanceof Node && this.item.innerEl.contains(target);
  }

  start(item: ExplorerItem): void {
    if (this.item === item) return;
    if (this.item) void this.finish('blur');
    this.item = item;
    item.renaming = true;
    const field = item.innerEl;
    const row = item.selfEl;
    const wasDraggable = row.getAttribute('draggable');
    row.addClass('is-being-renamed');
    // A draggable ancestor swallows text selection by mouse in the field.
    row.removeAttribute('draggable');
    field.setText(this.host.editableName(item));
    field.setAttribute('contenteditable', 'true');
    field.setAttribute('role', 'textbox');
    // Not `aria-label`: the host shows that as a tooltip over the field.
    field.setAttribute('aria-labelledby', this.host.labelId);
    field.setAttribute('spellcheck', 'false');
    field.setAttribute('autocapitalize', 'off');
    field.setAttribute('autocorrect', 'off');
    field.setAttribute('enterkeyhint', 'done');

    const listen = <K extends keyof HTMLElementEventMap>(type: K, handler: (evt: HTMLElementEventMap[K]) => void): void => {
      field.addEventListener(type, handler);
      this.cleanup.push(() => field.removeEventListener(type, handler));
    };
    listen('keydown', (evt) => {
      if (evt.isComposing) return;
      if (evt.key === 'Enter') {
        evt.preventDefault();
        evt.stopPropagation();
        void this.finish('enter');
      } else if (evt.key === 'Escape') {
        // Stopped here: an Escape that travels on would also close the drawer the tree sits in.
        evt.preventDefault();
        evt.stopPropagation();
        void this.finish('escape');
      } else {
        // Typing is text; nothing above may read it as a shortcut.
        evt.stopPropagation();
      }
    });
    listen('beforeinput', (evt) => {
      const type = (evt as InputEvent).inputType;
      // A name is one line of plain text.
      if (type === 'insertParagraph' || type === 'insertLineBreak' || type.startsWith('format')) evt.preventDefault();
    });
    listen('paste', (evt) => {
      evt.preventDefault();
      const text = (evt.clipboardData?.getData('text/plain') ?? '').replace(/[\r\n]+/g, ' ');
      insertText(field, text);
    });
    listen('drop', (evt) => evt.preventDefault());
    listen('blur', () => {
      // Switching to another window is not leaving the field: the caret is still there on return.
      if (!field.ownerDocument.hasFocus()) return;
      void this.finish('blur');
    });
    // The row is a click target (open, fold); a click in the field only places the caret.
    for (const type of ['click', 'dblclick', 'auxclick', 'contextmenu', 'pointerdown', 'mousedown'] as const) {
      listen(type, (evt) => evt.stopPropagation());
    }
    this.cleanup.push(() => {
      row.removeClass('is-being-renamed');
      if (wasDraggable !== null) row.setAttribute('draggable', wasDraggable);
      for (const name of ['contenteditable', 'role', 'aria-labelledby', 'spellcheck', 'autocapitalize', 'autocorrect', 'enterkeyhint', 'aria-invalid']) {
        field.removeAttribute(name);
      }
    });

    field.focus({ preventScroll: true });
    selectAll(field);
  }

  /** Ends the edit. With Enter or on leaving, the name is applied first; a refused name keeps the edit open. */
  async finish(how: 'enter' | 'blur' | 'escape'): Promise<void> {
    const item = this.item;
    if (!item || this.busy) return;
    const field = item.innerEl;
    let renamed = false;
    if (how !== 'escape') {
      const typed = field.textContent ?? '';
      this.busy = true;
      let problem: string | null;
      try {
        problem = await this.host.apply(item, typed);
      } finally {
        this.busy = false;
      }
      if (this.item !== item) return;
      if (problem) {
        this.problem?.hide();
        this.problem = new Notice(problem, 6000);
        field.setAttribute('aria-invalid', 'true');
        if (field.isConnected) {
          field.focus({ preventScroll: true });
          selectAll(field);
          return;
        }
        // The row is gone from the screen and cannot be edited any more: the old name stays.
      } else {
        renamed = true;
      }
    }
    this.problem?.hide();
    this.problem = null;
    this.item = null;
    item.renaming = false;
    for (const undo of this.cleanup.splice(0)) undo();
    const hadFocus = field.ownerDocument.activeElement === field;
    item.resetLabel();
    if (hadFocus) field.blur();
    this.host.done(item, how, renamed);
  }
}

function selectAll(field: HTMLElement): void {
  const selection = field.ownerDocument.getSelection();
  if (!selection) return;
  const range = field.ownerDocument.createRange();
  range.selectNodeContents(field);
  selection.removeAllRanges();
  selection.addRange(range);
}

function insertText(field: HTMLElement, text: string): void {
  const selection = field.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0 || !field.contains(selection.anchorNode)) {
    field.appendText(text);
    return;
  }
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const node = field.ownerDocument.createTextNode(text);
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  field.normalize();
}
