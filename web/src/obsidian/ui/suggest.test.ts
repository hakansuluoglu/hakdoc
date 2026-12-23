import type * as O from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Platform } from '../base/platform';
import { AbstractInputSuggest, PopoverSuggest } from './suggest';
import { fakeApp, press, tree, type FakeApp } from './testing';

let fake: FakeApp;
const savedPhone = Platform.isPhone;
beforeEach(() => {
  fake = fakeApp();
  Platform.isPhone = false;
});
afterEach(() => {
  fake.stop();
  Platform.isPhone = savedPhone;
  document.body.empty();
});

class Words extends PopoverSuggest<string> {
  picked: Array<[string, string]> = [];
  renderSuggestion(value: string, el: HTMLElement): void {
    el.setText(value);
  }
  selectSuggestion(value: string, evt: MouseEvent | KeyboardEvent): void {
    this.picked.push([value, evt.type]);
  }
}

describe('PopoverSuggest', () => {
  it('builds .suggestion-container > .suggestion in the constructor, with its keys registered', () => {
    const suggest = new Words(fake.app);
    expect(tree(suggest.suggestEl)).toBe('div.suggestion-container\n  div.suggestion');
    expect(suggest.suggestInnerEl.parentElement).toBe(suggest.suggestEl);
    expect(suggest.isOpen).toBe(false);
    expect(suggest.suggestEl.isConnected).toBe(false);
    expect(suggest.scope.keys.map((k) => k.key)).toEqual(['ArrowUp', 'ArrowDown', 'Enter', 'Escape']);
    // A child of the app scope: keys the popup does not use still reach the app's hotkeys.
    expect((suggest.scope as unknown as { parent: unknown }).parent).toBe(fake.scope);
    const parent = fake.scope;
    expect((new Words(fake.app, parent).scope as unknown as { parent: unknown }).parent).toBe(parent);
  });

  it('survives the Kanban constructor: every key unregistered, the popup emptied', () => {
    class Hostile extends Words {
      constructor(app: O.App) {
        super(app);
        [...this.scope.keys].forEach((k) => this.scope.unregister(k));
        this.suggestEl.addClass('date-suggest');
        this.suggestEl.empty();
      }
    }
    const suggest = new Hostile(fake.app);
    expect(suggest.scope.keys).toEqual([]);
    expect(() => {
      suggest.open();
      suggest.reposition({ left: 0, right: 10, top: 0, bottom: 10 });
      suggest.suggestions.setSuggestions(['a']);
      suggest.close();
    }).not.toThrow();
    // Opening again does not bring the keys back.
    suggest.open();
    expect(suggest.scope.keys).toEqual([]);
    suggest.close();
  });

  it('open attaches to body and pushes the scope; close undoes both', () => {
    const suggest = new Words(fake.app);
    suggest.suggestions.setSuggestions(['alpha', 'beta', 'gamma']);
    suggest.open();
    expect(suggest.isOpen).toBe(true);
    expect(suggest.suggestEl.parentElement).toBe(document.body);
    expect(fake.keymap.scope).toBe(suggest.scope);
    expect(Array.from(suggest.suggestInnerEl.children, (el) => el.className)).toEqual(['suggestion-item is-selected', 'suggestion-item', 'suggestion-item']);
    suggest.open();
    expect(document.body.querySelectorAll('.suggestion-container').length).toBe(1);
    suggest.close();
    expect(suggest.isOpen).toBe(false);
    expect(suggest.suggestEl.isConnected).toBe(false);
    expect(fake.keymap.scope).toBe(fake.scope);
    suggest.open();
    suggest.onHistoryBack();
    expect(suggest.isOpen).toBe(false);
  });

  it('arrows, Enter, click and Escape', () => {
    const suggest = new Words(fake.app);
    suggest.suggestions.setSuggestions(['alpha', 'beta', 'gamma']);
    suggest.open();
    expect(press('ArrowDown').defaultPrevented).toBe(true);
    press('ArrowDown');
    press('ArrowDown');
    press('ArrowDown');
    expect(suggest.suggestInnerEl.querySelector('.is-selected')?.textContent).toBe('beta');
    press('Enter');
    expect(suggest.picked).toEqual([['beta', 'keydown']]);
    (suggest.suggestInnerEl.children[2] as HTMLElement).click();
    expect(suggest.picked[1]).toEqual(['gamma', 'click']);
    // Selecting does not close by itself; the owner decides.
    expect(suggest.isOpen).toBe(true);
    press('Escape');
    expect(suggest.isOpen).toBe(false);
  });

  it('keys it does not use fall through to the app scope while open', () => {
    const hotkey = vi.fn(() => false as const);
    fake.scope.register(['Ctrl'], 's', hotkey);
    const suggest = new Words(fake.app);
    suggest.suggestions.setSuggestions(['a']);
    suggest.open();
    press('s', { ctrlKey: true });
    expect(hotkey).toHaveBeenCalledTimes(1);
  });

  it('a press inside the popup does not take the focus away', () => {
    const suggest = new Words(fake.app);
    suggest.suggestions.setSuggestions(['a']);
    suggest.open();
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    suggest.suggestInnerEl.firstElementChild?.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });

  it('reposition writes left and top (or bottom) and keeps the popup in the viewport', () => {
    const suggest = new Words(fake.app);
    suggest.suggestions.setSuggestions(['a']);
    suggest.open();
    suggest.reposition({ left: 100, right: 160, top: 40, bottom: 60 });
    expect(suggest.suggestEl.style.left).toBe('100px');
    expect(suggest.suggestEl.style.top).toBe('60px');
    expect(suggest.suggestEl.style.bottom).toBe('');
  });

  it('a row whose renderer throws does not break the list', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    class Fragile extends Words {
      renderSuggestion(value: string, el: HTMLElement): void {
        if (value === 'bad') throw new Error('boom');
        el.setText(value);
      }
    }
    const suggest = new Fragile(fake.app);
    suggest.suggestions.setSuggestions(['ok', 'bad', 'fine']);
    expect(suggest.suggestInnerEl.children.length).toBe(3);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('phone: a sheet with a grabber and no coordinates', () => {
    Platform.isPhone = true;
    const suggest = new Words(fake.app);
    suggest.suggestions.setSuggestions(['a']);
    suggest.open();
    expect(tree(suggest.suggestEl)).toBe('div.suggestion-container.mod-sheet\n  div.menu-grabber\n  div.suggestion\n    div.suggestion-item.is-selected');
    suggest.reposition({ left: 100, right: 160, top: 40, bottom: 60 });
    expect(suggest.suggestEl.style.left).toBe('');
    expect(suggest.suggestEl.style.top).toBe('');
    suggest.close();
    Platform.isPhone = false;
    suggest.open();
    expect(suggest.suggestEl.className).toBe('suggestion-container');
    expect(suggest.suggestEl.querySelector('.menu-grabber')).toBeNull();
  });
});

class Folders extends AbstractInputSuggest<string> {
  all = ['Inbox', 'Notes', 'Notes/Daily', 'Projects'];
  protected getSuggestions(query: string): string[] {
    return this.all.filter((path) => path.toLowerCase().includes(query.toLowerCase()));
  }
  renderSuggestion(value: string, el: HTMLElement): void {
    el.setText(value);
  }
}

function type(inputEl: HTMLInputElement, value: string): void {
  inputEl.value = value;
  inputEl.dispatchEvent(new InputEvent('input'));
}

describe('AbstractInputSuggest', () => {
  it('shows suggestions for what is typed and closes when nothing matches', () => {
    const inputEl = document.body.createEl('input');
    const suggest = new Folders(fake.app, inputEl);
    expect(suggest.limit).toBe(100);
    expect(suggest.isOpen).toBe(false);
    inputEl.focus();
    expect(suggest.isOpen).toBe(true);
    expect(suggest.suggestInnerEl.children.length).toBe(4);
    type(inputEl, 'notes');
    expect(Array.from(suggest.suggestInnerEl.children, (el) => el.textContent)).toEqual(['Notes', 'Notes/Daily']);
    type(inputEl, 'zzz');
    expect(suggest.isOpen).toBe(false);
    expect(document.body.querySelector('.suggestion-container')).toBeNull();
  });

  it('onSelect receives the chosen value; setValue and getValue go to the input', () => {
    const inputEl = document.body.createEl('input');
    const suggest = new Folders(fake.app, inputEl);
    const chosen: string[] = [];
    expect(
      suggest.onSelect((value) => {
        chosen.push(value);
        suggest.setValue(value);
        suggest.close();
      }),
    ).toBe(suggest);
    inputEl.focus();
    type(inputEl, 'pro');
    press('Enter');
    expect(chosen).toEqual(['Projects']);
    expect(inputEl.value).toBe('Projects');
    expect(suggest.getValue()).toBe('Projects');
    expect(suggest.isOpen).toBe(false);
  });

  it('the Templater form: select, set the value, trigger input, close', () => {
    const inputEl = document.body.createEl('input');
    class FileSuggest extends Folders {
      selectSuggestion(value: string): void {
        this.setValue(value);
        inputEl.trigger('input');
        this.close();
      }
    }
    const suggest = new FileSuggest(fake.app, inputEl);
    inputEl.focus();
    type(inputEl, 'in');
    (suggest.suggestInnerEl.firstElementChild as HTMLElement).click();
    expect(inputEl.value).toBe('Inbox');
    expect(suggest.isOpen).toBe(false);
  });

  it('honours limit; blur and a press elsewhere close', () => {
    const inputEl = document.body.createEl('input');
    const other = document.body.createEl('button');
    const suggest = new Folders(fake.app, inputEl);
    suggest.limit = 2;
    inputEl.focus();
    expect(suggest.suggestInnerEl.children.length).toBe(2);
    inputEl.blur();
    expect(suggest.isOpen).toBe(false);
    inputEl.focus();
    expect(suggest.isOpen).toBe(true);
    other.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(suggest.isOpen).toBe(false);
  });

  it('async getSuggestions: a result that arrives after close is dropped', async () => {
    let resolve!: (values: string[]) => void;
    class Slow extends AbstractInputSuggest<string> {
      protected getSuggestions(): Promise<string[]> {
        return new Promise((r) => (resolve = r));
      }
      renderSuggestion(value: string, el: HTMLElement): void {
        el.setText(value);
      }
    }
    const inputEl = document.body.createEl('input');
    const suggest = new Slow(fake.app, inputEl);
    type(inputEl, 'a');
    suggest.close();
    resolve(['late']);
    await Promise.resolve();
    await Promise.resolve();
    expect(suggest.isOpen).toBe(false);
    type(inputEl, 'ab');
    resolve(['in time']);
    await Promise.resolve();
    await Promise.resolve();
    expect(suggest.isOpen).toBe(true);
    expect(suggest.suggestInnerEl.textContent).toBe('in time');
  });

  it('works on a contenteditable div', () => {
    const div = document.body.createDiv({ attr: { contenteditable: 'true' } });
    const suggest = new Folders(fake.app, div);
    suggest.setValue('Notes');
    expect(div.textContent).toBe('Notes');
    expect(suggest.getValue()).toBe('Notes');
    div.dispatchEvent(new InputEvent('input'));
    expect(suggest.isOpen).toBe(true);
    expect(suggest.suggestInnerEl.children.length).toBe(2);
  });
});

describe('PopoverSuggest instructions', () => {
  it('setInstructions renders the footer inside the popup, once', () => {
    const suggest = new Words(fake.app);
    suggest.setInstructions([{ command: '↵', purpose: 'to accept' }]);
    suggest.setInstructions([
      { command: '↑↓', purpose: 'to navigate' },
      { command: 'esc', purpose: 'to dismiss' },
    ]);
    expect(tree(suggest.suggestEl)).toBe(
      [
        'div.suggestion-container',
        '  div.suggestion',
        '  div.prompt-instructions',
        '    div.prompt-instruction',
        '      span.prompt-instruction-command',
        '      span',
        '    div.prompt-instruction',
        '      span.prompt-instruction-command',
        '      span',
      ].join('\n'),
    );
  });
});
