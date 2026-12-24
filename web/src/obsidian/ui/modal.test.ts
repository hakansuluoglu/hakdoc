import type * as O from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmationModal, FuzzySuggestModal, Modal, SuggestModal } from './modal';
import { fakeApp, press, tree, type FakeApp } from './testing';

let fake: FakeApp;
beforeEach(() => {
  fake = fakeApp();
});
afterEach(() => {
  fake.stop();
  document.body.empty();
});

describe('Modal', () => {
  it('builds the whole tree of DC §7.1 in the constructor, detached', () => {
    const modal = new Modal(fake.app);
    expect(tree(modal.containerEl)).toBe(
      [
        'div.modal-container',
        '  div.modal-bg',
        '  div.modal',
        '    div.modal-header-button.mod-raised.clickable-icon.modal-close-button',
        '      svg.svg-icon.lucide-x',
        '    div.modal-header',
        '      div.modal-title',
        '    div.modal-content',
      ].join('\n'),
    );
    expect(modal.containerEl.isConnected).toBe(false);
    expect(modal.app).toBe(fake.app);
    expect(modal.bgEl.className).toBe('modal-bg');
    expect(modal.bgEl.style.opacity).not.toBe('');
    expect(modal.headerEl.className).toBe('modal-header');
    expect(modal.titleEl.parentElement).toBe(modal.headerEl);
    expect(modal.closeButtonEl.getAttribute('aria-label')).toBeTruthy();
    expect(modal.shouldRestoreSelection).toBe(true);
    // The scope has its Escape handler from the start and no parent: hotkeys do not run behind a dialog.
    expect(modal.scope.keys.some((k) => k.key === 'Escape')).toBe(true);
    expect((modal.scope as unknown as { parent?: unknown }).parent).toBeUndefined();
  });

  it('subclass code can use every element right after super()', () => {
    class Sub extends Modal {
      constructor(app: O.App) {
        super(app);
        this.setTitle('Title').setContent('Body');
        this.contentEl.createEl('input');
        this.modalEl.addClass('my-modal');
        this.scope.register(['Mod'], 'Enter', () => false);
      }
    }
    const modal = new Sub(fake.app);
    expect(modal.titleEl.textContent).toBe('Title');
    expect(modal.contentEl.childNodes.length).toBe(2);
    modal.setContent(createFragment((f) => f.createEl('strong', { text: 'foo' })));
    expect(modal.contentEl.innerHTML).toBe('<strong>foo</strong>');
  });

  it('open attaches to body, pushes the scope, calls onOpen; close reverses it and calls onClose then the close callback', () => {
    const order: string[] = [];
    class Sub extends Modal {
      onOpen(): void {
        order.push('onOpen:' + String(this.containerEl.isConnected));
      }
      onClose(): void {
        order.push('onClose:' + String(this.containerEl.isConnected));
      }
    }
    const modal = new Sub(fake.app);
    modal.setCloseCallback(() => order.push('callback'));
    modal.open();
    expect(modal.containerEl.parentElement).toBe(document.body);
    expect(modal.containerEl.classList.contains('mod-dim')).toBe(true);
    expect(fake.keymap.scope).toBe(modal.scope);
    // Opening twice changes nothing.
    modal.open();
    expect(document.body.querySelectorAll('.modal-container').length).toBe(1);
    expect(order).toEqual(['onOpen:true']);

    modal.close();
    expect(modal.containerEl.isConnected).toBe(false);
    expect(fake.keymap.scope).toBe(fake.scope);
    expect(order).toEqual(['onOpen:true', 'onClose:false', 'callback']);
    // Closing a closed modal does nothing: no second onClose.
    modal.close();
    expect(order.length).toBe(3);
    // A modal object can be opened again.
    modal.open();
    expect(modal.containerEl.isConnected).toBe(true);
    modal.onHistoryBack();
    expect(modal.containerEl.isConnected).toBe(false);
  });

  it('base onOpen and onClose are no-ops that plugins can call through super', () => {
    const modal = new Modal(fake.app);
    expect(() => {
      void modal.onOpen();
      modal.onClose();
    }).not.toThrow();
  });

  it('Escape, the close button and a press on the backdrop close it', () => {
    const modal = new Modal(fake.app);
    modal.open();
    const escape = press('Escape');
    expect(escape.defaultPrevented).toBe(true);
    expect(modal.containerEl.isConnected).toBe(false);

    modal.open();
    modal.closeButtonEl.click();
    expect(modal.containerEl.isConnected).toBe(false);

    modal.open();
    modal.bgEl.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    modal.bgEl.click();
    expect(modal.containerEl.isConnected).toBe(false);

    // A drag that began inside the dialog and ended on the backdrop is not a dismissal.
    modal.open();
    modal.contentEl.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    modal.containerEl.click();
    expect(modal.containerEl.isConnected).toBe(true);
    // A click inside never closes.
    modal.contentEl.click();
    expect(modal.containerEl.isConnected).toBe(true);
  });

  it('stacks: one container per modal in open order, Escape closes the top one only', () => {
    const first = new Modal(fake.app);
    const second = new Modal(fake.app);
    first.open();
    second.open();
    const containers = Array.from(document.body.querySelectorAll(':scope > .modal-container'));
    expect(containers).toEqual([first.containerEl, second.containerEl]);
    expect(fake.keymap.scope).toBe(second.scope);
    press('Escape');
    expect(second.containerEl.isConnected).toBe(false);
    expect(first.containerEl.isConnected).toBe(true);
    expect(fake.keymap.scope).toBe(first.scope);
    press('Escape');
    expect(first.containerEl.isConnected).toBe(false);
    expect(fake.keymap.scope).toBe(fake.scope);
  });

  it('closing the lower of two modals leaves the upper one working', () => {
    const first = new Modal(fake.app);
    const second = new Modal(fake.app);
    first.open();
    second.open();
    first.close();
    expect(fake.keymap.scope).toBe(second.scope);
    press('Escape');
    expect(second.containerEl.isConnected).toBe(false);
  });

  it('a modal closed from underneath another one leaves the focus in the one on top', () => {
    const outside = document.body.createEl('input');
    outside.focus();
    const lower = new Modal(fake.app);
    const upper = new Modal(fake.app);
    const field = upper.contentEl.createEl('input');
    lower.open();
    upper.open();
    field.focus();
    lower.close();
    expect(document.activeElement).toBe(field);
    upper.close();
    // The element the upper modal remembered went away with the lower one; nothing is focused by force.
    expect(upper.containerEl.isConnected).toBe(false);
  });

  it('does not let app hotkeys through while open', () => {
    const hotkey = vi.fn(() => false as const);
    fake.scope.register(['Mod'], 'p', hotkey);
    const modal = new Modal(fake.app);
    modal.open();
    press('p', { ctrlKey: true, metaKey: true });
    expect(hotkey).not.toHaveBeenCalled();
    modal.close();
    press('p', { ctrlKey: true });
    press('p', { metaKey: true });
    expect(hotkey).toHaveBeenCalledTimes(1);
  });

  it('moves the focus into the dialog and puts it back on close', () => {
    const outside = document.body.createEl('input');
    outside.focus();
    const modal = new Modal(fake.app);
    modal.open();
    expect(modal.containerEl.contains(document.activeElement)).toBe(true);
    modal.close();
    expect(document.activeElement).toBe(outside);

    // Focus set by onOpen is respected.
    class Focusing extends Modal {
      field = this.contentEl.createEl('input');
      onOpen(): void {
        this.field.focus();
      }
    }
    const focusing = new Focusing(fake.app);
    focusing.open();
    expect(document.activeElement).toBe(focusing.field);
    focusing.close();
    expect(document.activeElement).toBe(outside);
  });

  it('a field that holds the focus leaves it before the dialog goes away', () => {
    // Safari and Firefox send no `blur` to a focused element that is removed; a suggestion list
    // that closes on blur would stay on the screen.
    const modal = new Modal(fake.app);
    const field = modal.contentEl.createEl('input');
    modal.open();
    field.focus();
    let blurredWhileAttached: boolean | null = null;
    field.addEventListener('blur', () => (blurredWhileAttached = field.isConnected));
    modal.close();
    expect(blurredWhileAttached).toBe(true);
  });

  it('a field that closes its dialog when it loses the focus ends it once, not twice', () => {
    // Inputs that close on blur are common in plugin dialogs. The blur that close() itself sends
    // re-enters close(); the outer call must stop there.
    const outside = document.body.createEl('input');
    outside.focus();
    const calls: string[] = [];
    class Closing extends Modal {
      field = this.contentEl.createEl('input');
      onOpen(): void {
        this.field.addEventListener('blur', () => this.close());
        this.field.focus();
      }
      onClose(): void {
        calls.push('onClose');
      }
    }
    const modal = new Closing(fake.app);
    modal.setCloseCallback(() => void calls.push('callback'));
    modal.open();
    modal.close();
    expect(calls).toEqual(['onClose', 'callback']);
    expect(modal.containerEl.isConnected).toBe(false);
    expect(document.activeElement).toBe(outside);
  });

  it('a dialog opened by a field as it loses the focus keeps the focus', () => {
    const outside = document.body.createEl('input');
    outside.focus();
    const second = new Modal(fake.app);
    const secondField = second.contentEl.createEl('input');
    class Asking extends Modal {
      field = this.contentEl.createEl('input');
      onOpen(): void {
        this.field.addEventListener('blur', () => {
          second.open();
          secondField.focus();
        });
        this.field.focus();
      }
    }
    const first = new Asking(fake.app);
    first.open();
    first.close();
    expect(first.containerEl.isConnected).toBe(false);
    expect(second.containerEl.isConnected).toBe(true);
    expect(document.activeElement).toBe(secondField);
    second.close();
  });

  it('gives the focus back also when it sat on an element that is not HTML', () => {
    // A link inside a diagram is an SVG element: it is inside the dialog all the same.
    const outside = document.body.createEl('input');
    outside.focus();
    const modal = new Modal(fake.app);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('tabindex', '0');
    modal.contentEl.appendChild(svg);
    modal.open();
    svg.focus();
    expect(document.activeElement).toBe(svg);
    modal.close();
    expect(document.activeElement).toBe(outside);
  });

  it('gives the focus back to an element that is not HTML', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('tabindex', '0');
    document.body.appendChild(svg);
    svg.focus();
    expect(document.activeElement).toBe(svg);
    const modal = new Modal(fake.app);
    modal.open();
    modal.close();
    expect(document.activeElement).toBe(svg);
    svg.remove();
  });

  it('Tab cycles inside the dialog', () => {
    const modal = new Modal(fake.app);
    const a = modal.contentEl.createEl('input');
    const b = modal.contentEl.createEl('button');
    modal.open();
    b.focus();
    // After the last field comes the first focusable element of the dialog: its close button.
    expect(press('Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(modal.closeButtonEl);
    press('Tab');
    expect(document.activeElement).toBe(a);
    press('Tab', { shiftKey: true });
    expect(document.activeElement).toBe(modal.closeButtonEl);
    press('Tab', { shiftKey: true });
    expect(document.activeElement).toBe(b);
  });

  it('works with an app object that has no keymap (early boot, tests)', () => {
    const modal = new Modal({} as O.App);
    expect(() => {
      modal.open();
      modal.close();
    }).not.toThrow();
  });

  it('an async onOpen that rejects is logged, not thrown', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    class Failing extends Modal {
      async onOpen(): Promise<void> {
        throw new Error('nope');
      }
    }
    const modal = new Failing(fake.app);
    expect(() => modal.open()).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    modal.close();
  });
});

class Fruits extends SuggestModal<string> {
  chosen: Array<[string, string]> = [];
  log: string[] = [];
  items = ['apple', 'apricot', 'banana', 'cherry'];
  getSuggestions(query: string): string[] {
    return this.items.filter((item) => item.includes(query));
  }
  renderSuggestion(value: string, el: HTMLElement): void {
    el.setText(value);
  }
  onChooseSuggestion(item: string, evt: MouseEvent | KeyboardEvent): void {
    this.log.push('choose');
    this.chosen.push([item, evt.type]);
  }
  onClose(): void {
    this.log.push('close');
  }
}

function type(inputEl: HTMLInputElement, value: string): void {
  inputEl.value = value;
  // Non-bubbling, like the events plugins dispatch themselves.
  inputEl.dispatchEvent(new InputEvent('input'));
}

describe('SuggestModal', () => {
  it('replaces .modal with the prompt tree of DC §7.2', () => {
    const modal = new Fruits(fake.app);
    modal.setInstructions([{ command: '↑↓', purpose: 'to navigate' }]);
    expect(tree(modal.containerEl)).toBe(
      [
        'div.modal-container',
        '  div.modal-bg',
        '  div.prompt',
        '    div.prompt-input-container.mod-raised',
        '      input.prompt-input',
        '      div.prompt-input-cta',
        '      div.search-input-clear-button',
        '    div.prompt-results',
        '    div.prompt-instructions',
        '      div.prompt-instruction',
        '        span.prompt-instruction-command',
        '        span',
      ].join('\n'),
    );
    expect(modal.modalEl.className).toBe('prompt');
    expect(modal.resultContainerEl.className).toBe('prompt-results');
    const inputEl = modal.inputEl;
    expect(inputEl.type).toBe('text');
    expect(inputEl.getAttribute('autocapitalize')).toBe('off');
    expect(inputEl.getAttribute('spellcheck')).toBe('false');
    expect(inputEl.getAttribute('enterkeyhint')).toBe('done');
    modal.setPlaceholder('Pick a fruit');
    expect(inputEl.placeholder).toBe('Pick a fruit');
    expect(modal.emptyStateText).toBeTruthy();
    expect(modal.limit).toBeGreaterThan(0);
    // Later calls replace the instructions.
    modal.setInstructions([
      { command: '↵', purpose: 'to use' },
      { command: 'esc', purpose: 'to dismiss' },
    ]);
    expect(modal.modalEl.querySelectorAll('.prompt-instructions').length).toBe(1);
    expect(Array.from(modal.modalEl.querySelectorAll('.prompt-instruction'), (el) => el.textContent)).toEqual(['↵to use', 'escto dismiss']);
  });

  it('shows the suggestions for the empty query on open, with the first row selected and the input focused', () => {
    const modal = new Fruits(fake.app);
    modal.open();
    const rows = Array.from(modal.resultContainerEl.children);
    expect(rows.map((row) => row.textContent)).toEqual(['apple', 'apricot', 'banana', 'cherry']);
    expect(rows.map((row) => row.className)).toEqual(['suggestion-item is-selected', 'suggestion-item', 'suggestion-item', 'suggestion-item']);
    expect(document.activeElement).toBe(modal.inputEl);
  });

  it('typing filters; no match shows the empty state text', () => {
    const modal = new Fruits(fake.app);
    modal.open();
    type(modal.inputEl, 'ap');
    expect(Array.from(modal.resultContainerEl.children, (row) => row.textContent)).toEqual(['apple', 'apricot']);
    modal.emptyStateText = 'Nothing here';
    type(modal.inputEl, 'zzz');
    expect(modal.resultContainerEl.innerHTML).toBe('<div class="suggestion-empty">Nothing here</div>');
    // The clear button empties the query and refreshes.
    modal.clearButtonEl.click();
    expect(modal.inputEl.value).toBe('');
    expect(modal.resultContainerEl.children.length).toBe(4);
  });

  it('a prompt that is opened again starts with an empty query and the full list', () => {
    const modal = new Fruits(fake.app);
    modal.open();
    type(modal.inputEl, 'ban');
    press('Enter');
    expect(modal.chosen).toEqual([['banana', 'keydown']]);
    // The query is still readable after the choice was handed over.
    expect(modal.inputEl.value).toBe('ban');
    modal.open();
    expect(modal.inputEl.value).toBe('');
    expect(Array.from(modal.resultContainerEl.children, (row) => row.textContent)).toEqual(['apple', 'apricot', 'banana', 'cherry']);
    modal.close();
    // A query set by the plugin between two openings is kept.
    modal.inputEl.value = 'ch';
    modal.open();
    expect(modal.inputEl.value).toBe('ch');
    expect(Array.from(modal.resultContainerEl.children, (row) => row.textContent)).toEqual(['cherry']);
  });

  it('keeps a query the plugin puts in before opening again, also when it equals the last one', () => {
    const modal = new Fruits(fake.app);
    modal.open();
    type(modal.inputEl, 'ban');
    press('Enter');
    // "Prefill from the selection": the same text is selected again.
    modal.inputEl.value = 'ban';
    // A defensive close() of the closed prompt changes nothing.
    modal.close();
    modal.open();
    expect(modal.inputEl.value).toBe('ban');
    expect(Array.from(modal.resultContainerEl.children, (row) => row.textContent)).toEqual(['banana']);
    modal.close();
  });

  it('honours limit', () => {
    const modal = new Fruits(fake.app);
    modal.limit = 2;
    modal.open();
    expect(modal.resultContainerEl.children.length).toBe(2);
    modal.limit = 0;
    type(modal.inputEl, '');
    expect(modal.resultContainerEl.children.length).toBe(4);
  });

  it('arrow keys move the selection and wrap; Enter chooses; onClose runs before onChooseSuggestion', () => {
    const modal = new Fruits(fake.app);
    modal.open();
    const selected = (): string | null => modal.resultContainerEl.querySelector('.is-selected')?.textContent ?? null;
    expect(press('ArrowDown').defaultPrevented).toBe(true);
    expect(selected()).toBe('apricot');
    press('ArrowUp');
    press('ArrowUp');
    expect(selected()).toBe('cherry');
    press('ArrowDown');
    expect(selected()).toBe('apple');
    expect(modal.resultContainerEl.querySelectorAll('.is-selected').length).toBe(1);
    press('ArrowDown');
    press('Enter');
    expect(modal.chosen).toEqual([['apricot', 'keydown']]);
    expect(modal.log).toEqual(['close', 'choose']);
    expect(modal.containerEl.isConnected).toBe(false);
  });

  it('Enter with a modifier is left to the plugin (the built-in Enter needs no modifiers)', () => {
    const modal = new Fruits(fake.app);
    const custom = vi.fn((evt: KeyboardEvent) => {
      modal.selectActiveSuggestion(evt);
      return false;
    });
    modal.scope.register(['Shift'], 'Enter', custom);
    modal.open();
    press('Enter', { shiftKey: true });
    expect(custom).toHaveBeenCalledTimes(1);
    expect(modal.chosen).toEqual([['apple', 'keydown']]);
  });

  it('the pointer selects on move and chooses on click', () => {
    const modal = new Fruits(fake.app);
    modal.open();
    const rows = Array.from(modal.resultContainerEl.children) as HTMLElement[];
    rows[2]?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    expect(rows.map((row) => row.classList.contains('is-selected'))).toEqual([false, false, true, false]);
    rows[3]?.click();
    expect(modal.chosen).toEqual([['cherry', 'click']]);
    expect(modal.containerEl.isConnected).toBe(false);
  });

  it('Escape closes without choosing', () => {
    const modal = new Fruits(fake.app);
    modal.open();
    press('Escape');
    expect(modal.containerEl.isConnected).toBe(false);
    expect(modal.chosen).toEqual([]);
    expect(modal.log).toEqual(['close']);
  });

  it('async getSuggestions: a slow answer never overwrites a newer one', async () => {
    const resolvers = new Map<string, (values: string[]) => void>();
    class Slow extends SuggestModal<string> {
      getSuggestions(query: string): Promise<string[]> {
        return new Promise((resolve) => resolvers.set(query, resolve));
      }
      renderSuggestion(value: string, el: HTMLElement): void {
        el.setText(value);
      }
      onChooseSuggestion(): void {}
    }
    const modal = new Slow(fake.app);
    modal.open();
    type(modal.inputEl, 'a');
    type(modal.inputEl, 'ab');
    resolvers.get('ab')?.(['ab-result']);
    await Promise.resolve();
    resolvers.get('a')?.(['a-result']);
    resolvers.get('')?.(['initial']);
    await Promise.resolve();
    await Promise.resolve();
    expect(Array.from(modal.resultContainerEl.children, (row) => row.textContent)).toEqual(['ab-result']);
  });

  it('plugins can drive the list through chooser, and a default value set in onOpen is honoured', () => {
    class Preset extends Fruits {
      onOpen(): void {
        this.inputEl.value = 'ban';
        this.inputEl.dispatchEvent(new InputEvent('input'));
      }
    }
    const modal = new Preset(fake.app);
    modal.open();
    expect(Array.from(modal.resultContainerEl.children, (row) => row.textContent)).toEqual(['banana']);
    expect(modal.chooser.values).toEqual(['banana']);
    expect(modal.chooser.selectedItem).toBe(0);
    modal.chooser.setSuggestions(['x', 'y']);
    modal.chooser.setSelectedItem(1, null);
    expect(modal.chooser.suggestions[1]?.classList.contains('is-selected')).toBe(true);
  });
});

describe('FuzzySuggestModal', () => {
  class Files extends FuzzySuggestModal<{ path: string }> {
    picked: string[] = [];
    getItems(): Array<{ path: string }> {
      return [{ path: 'Daily/2024-01-01.md' }, { path: 'Projects/HakDoc.md' }, { path: 'Inbox.md' }];
    }
    getItemText(item: { path: string }): string {
      return item.path;
    }
    onChooseItem(item: { path: string }): void {
      this.picked.push(item.path);
    }
  }

  it('lists every item for an empty query and ranks fuzzy matches otherwise', () => {
    const modal = new Files(fake.app);
    expect(modal.getSuggestions('').map((match) => match.item.path)).toEqual(['Daily/2024-01-01.md', 'Projects/HakDoc.md', 'Inbox.md']);
    const matches = modal.getSuggestions('hak');
    expect(matches.map((match) => match.item.path)).toEqual(['Projects/HakDoc.md']);
    expect(matches[0]?.match.matches.length).toBeGreaterThan(0);
    expect(modal.getSuggestions('zzzz')).toEqual([]);
  });

  it('highlights the matched characters and hands the item to onChooseItem', () => {
    const modal = new Files(fake.app);
    modal.open();
    type(modal.inputEl, 'inbox');
    const row = modal.resultContainerEl.querySelector('.suggestion-item') as HTMLElement;
    expect(row.textContent).toBe('Inbox.md');
    expect(row.querySelector('span.suggestion-highlight')?.textContent).toBe('Inbox');
    press('Enter');
    expect(modal.picked).toEqual(['Inbox.md']);
  });
});

describe('ConfirmationModal', () => {
  it('marks the container and has a button row', () => {
    const modal = new ConfirmationModal(fake.app);
    expect(modal.containerEl.classList.contains('mod-confirmation')).toBe(true);
    expect(modal.buttonContainerEl.className).toBe('modal-button-container');
    expect(modal.buttonContainerEl.parentElement).toBe(modal.modalEl);
    expect(modal.modalEl.lastElementChild).toBe(modal.buttonContainerEl);
    expect(modal.addClass('mod-lg extra')).toBe(modal);
    expect(modal.modalEl.classList.contains('mod-lg')).toBe(true);
  });

  it('buttons close the dialog after their handler unless it returns truthy; cancel closes', async () => {
    const modal = new ConfirmationModal(fake.app);
    const calls: string[] = [];
    let keepOpen = true;
    const checkbox = vi.fn();
    modal
      .setTitle('Delete file')
      .addCheckbox("Don't ask again", checkbox)
      .addButton((button) =>
        button
          .setButtonText('Delete')
          .setWarning()
          .onClick(() => {
            calls.push('delete');
            return keepOpen;
          }),
      )
      .addCancelButton();
    modal.open();
    const [remove, cancel] = Array.from(modal.buttonContainerEl.querySelectorAll('button'));
    expect(cancel?.className).toBe('mod-cancel');
    expect(cancel?.textContent).toBe('Cancel');
    // The primary button has the focus, so Enter confirms.
    expect(document.activeElement).toBe(remove);

    const box = modal.buttonContainerEl.querySelector('label.mod-checkbox input') as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    expect(checkbox).toHaveBeenCalledWith(true);

    remove?.click();
    expect(calls).toEqual(['delete']);
    expect(modal.containerEl.isConnected).toBe(true);
    keepOpen = false;
    remove?.click();
    expect(modal.containerEl.isConnected).toBe(false);

    modal.open();
    cancel?.click();
    expect(modal.containerEl.isConnected).toBe(false);
    expect(calls).toEqual(['delete', 'delete']);
  });

  it('setInitialFocus picks the focused button; the last call wins', () => {
    const modal = new ConfirmationModal(fake.app);
    modal
      .addButton((button) => button.setButtonText('A').setCta().setInitialFocus())
      .addButton((button) => button.setButtonText('B').setInitialFocus())
      .addCancelButton('No');
    modal.open();
    expect(document.activeElement?.textContent).toBe('B');
  });
});
