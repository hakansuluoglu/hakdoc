// Editing a name in place: the label of the row becomes editable. Enter or leaving the field keeps
// the name, Escape drops the edit. With Enter, a name that cannot be used never costs the user
// their text: the field stays open with what was typed and a notice says what is wrong. Leaving the
// field with a name that cannot be used ends the edit with the old name (and the notice): a phone
// has no Escape key, so a field that held on to the focus there could not be left at all.
import { Notice } from '@obsidian';
import type { ExplorerItem } from './items';

export type RenameEnd = 'enter' | 'blur' | 'escape';

export interface RenameHost {
  /** Id of the element that names the field for assistive technology. */
  labelId: string;
  /** Applies the name. Resolves with a sentence for the user when it cannot be used. */
  apply(item: ExplorerItem, name: string): Promise<string | null>;
  /** The text the field starts with. */
  editableName(item: ExplorerItem): string;
  /** Called once the edit is over, whichever way. `how` tells Enter from the other ways out. */
  done(item: ExplorerItem, how: RenameEnd, renamed: boolean): void;
}

/** One edit, with its own listeners: a second edit that starts while the first is being applied must not get them mixed up. */
interface Edit {
  item: ExplorerItem;
  field: HTMLElement;
  undo: Array<() => void>;
  /** The name is on its way to the vault. */
  busy: boolean;
  ended: boolean;
}

export class InlineRename {
  private host: RenameHost;
  private edit: Edit | null = null;
  private problem: Notice | null = null;

  constructor(host: RenameHost) {
    this.host = host;
  }

  /** The row whose name is being edited. */
  get item(): ExplorerItem | null {
    return this.edit?.item ?? null;
  }

  get active(): boolean {
    return this.edit !== null;
  }

  /** Whether `target` is the field being edited (keys typed there are text, not commands). */
  owns(target: EventTarget | null): boolean {
    return !!this.edit && target instanceof Node && this.edit.field.contains(target);
  }

  start(item: ExplorerItem): void {
    if (this.edit?.item === item) return;
    if (this.edit) this.supersede(this.edit);
    const field = item.innerEl;
    const row = item.selfEl;
    const edit: Edit = { item, field, undo: [], busy: false, ended: false };
    this.edit = edit;
    item.renaming = true;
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
      edit.undo.push(() => field.removeEventListener(type, handler));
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
    edit.undo.push(() => {
      row.removeClass('is-being-renamed');
      if (wasDraggable !== null) row.setAttribute('draggable', wasDraggable);
      for (const name of ['contenteditable', 'role', 'aria-labelledby', 'spellcheck', 'autocapitalize', 'autocorrect', 'enterkeyhint', 'aria-invalid']) {
        field.removeAttribute(name);
      }
    });

    field.focus({ preventScroll: true });
    selectAll(field);
  }

  /**
   * Ends the edit. With Enter or on leaving, the name is applied first. A refused name keeps the
   * field open after Enter and gives the old name back after leaving; either way a notice says why.
   */
  async finish(how: RenameEnd): Promise<void> {
    const edit = this.edit;
    if (!edit || edit.busy) return;
    const { item, field } = edit;
    if (how === 'escape') {
      this.end(edit, how, false);
      return;
    }
    const typed = field.textContent ?? '';
    // Leaving an emptied field is giving up on the edit, not asking for an empty name.
    if (how === 'blur' && typed.trim() === '') {
      this.end(edit, how, false);
      return;
    }
    edit.busy = true;
    let problem: string | null;
    try {
      problem = await this.host.apply(item, typed);
    } finally {
      edit.busy = false;
    }
    if (problem) this.say(problem);
    // Another edit took over while the name was on its way.
    if (edit.ended) return;
    if (problem && how === 'enter' && field.isConnected) {
      field.setAttribute('aria-invalid', 'true');
      field.focus({ preventScroll: true });
      selectAll(field);
      return;
    }
    if (!problem) {
      this.problem?.hide();
      this.problem = null;
    }
    this.end(edit, how, !problem);
  }

  private say(problem: string): void {
    this.problem?.hide();
    this.problem = new Notice(problem, 6000);
  }

  /** Takes the editing dress off the row and tells the host. Safe to call once per edit. */
  private end(edit: Edit, how: RenameEnd, renamed: boolean): void {
    if (edit.ended) return;
    edit.ended = true;
    if (this.edit === edit) this.edit = null;
    const { item, field } = edit;
    item.renaming = false;
    for (const undo of edit.undo.splice(0)) undo();
    const hadFocus = field.ownerDocument.activeElement === field;
    item.resetLabel();
    if (hadFocus) field.blur();
    this.host.done(item, how, renamed);
  }

  /** A second edit starts: the first one ends now, and what was typed in it is still applied. */
  private supersede(edit: Edit): void {
    const typed = edit.field.textContent ?? '';
    const applying = edit.busy;
    this.end(edit, 'blur', false);
    if (applying || typed.trim() === '') return;
    void this.host.apply(edit.item, typed).then(
      (problem) => {
        if (problem) this.say(problem);
      },
      (error: unknown) => console.error(error),
    );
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
