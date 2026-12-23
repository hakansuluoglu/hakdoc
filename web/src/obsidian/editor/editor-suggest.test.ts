import type * as O from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ui/suggest', async () => await import('./suggests/fake-popover'));

import { EditorSuggest } from './editor-suggest';
import { EditorSuggestManager } from './editor-suggest-manager';
import { CalloutSuggest } from './suggests/callout-suggest';
import { LinkSuggest } from './suggests/link-suggest';
import { SubpathSuggest } from './suggests/subpath-suggest';
import { TagSuggest } from './suggests/tag-suggest';
import { createFakeApp, fakeFile } from './testing/fake-app';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** The fake base's observable members. */
interface Popup {
  suggestEl: HTMLElement;
  suggestInnerEl: HTMLElement;
  suggestions: { values: unknown[] };
  isOpen: boolean;
  lastRect: unknown;
  opens: number;
  closes: number;
}
const popup = (suggest: unknown): Popup => suggest as Popup;

interface FakeEditor extends O.Editor {
  focused: boolean;
  cursor: O.EditorPosition;
  anchor: O.EditorPosition;
  line: string;
}

/** A one-line editor with just what the trigger protocol reads. */
function fakeEditor(line: string, ch: number = line.length, withCm = true): FakeEditor {
  const editor: any = {
    focused: true,
    line,
    cursor: { line: 0, ch },
    anchor: { line: 0, ch },
    getCursor(side?: string) {
      if (side == 'from') return editor.anchor.ch < editor.cursor.ch ? editor.anchor : editor.cursor;
      if (side == 'to') return editor.anchor.ch < editor.cursor.ch ? editor.cursor : editor.anchor;
      return editor.cursor;
    },
    getLine: () => editor.line,
    hasFocus: () => editor.focused,
    coordsAtPos: (pos: O.EditorPosition) => ({ left: pos.ch * 10, right: pos.ch * 10 + 1, top: 20, bottom: 40 }),
  };
  if (withCm) {
    editor.cm = {
      get hasFocus() {
        return editor.focused;
      },
    };
  }
  return editor;
}

/** Suggests words after `@`; what `getSuggestions` returns is set per test. */
class AtSuggest extends EditorSuggest<string> {
  result: unknown = ['ada', 'bob'];
  asked: string[] = [];
  selected: string[] = [];
  onTrigger(cursor: O.EditorPosition, editor: O.Editor): O.EditorSuggestTriggerInfo | null {
    const m = /@(\w*)$/.exec(editor.getLine(cursor.line).slice(0, cursor.ch));
    if (!m) return null;
    return { start: { line: cursor.line, ch: cursor.ch - m[1]!.length }, end: cursor, query: m[1]! };
  }
  getSuggestions(context: O.EditorSuggestContext): string[] | Promise<string[]> {
    this.asked.push(context.query);
    return this.result as string[];
  }
  renderSuggestion(value: string, el: HTMLElement): void {
    el.setText(value);
  }
  selectSuggestion(value: string): void {
    this.selected.push(value);
  }
}

afterEach(() => {
  document.body.empty();
  vi.restoreAllMocks();
});

describe('EditorSuggest', () => {
  it('starts without context, with limit 100, and keeps the focus in the editor on a press in the popup', () => {
    const suggest = new AtSuggest(createFakeApp());
    expect(suggest.context).toBeNull();
    expect(suggest.limit).toBe(100);
    expect(Object.prototype.hasOwnProperty.call(suggest, 'context')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(suggest, 'limit')).toBe(true);
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    popup(suggest).suggestEl.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });

  it('renders instructions inside the popup element and replaces them on a second call', () => {
    const suggest = new AtSuggest(createFakeApp());
    suggest.setInstructions([
      { command: '↑↓', purpose: 'to navigate' },
      { command: '↵', purpose: 'to use' },
    ]);
    const container = popup(suggest).suggestEl.querySelector(':scope > .prompt-instructions')!;
    expect(Array.from(container.children).map((row) => [row.className, row.children[0]!.className, row.children[0]!.textContent, row.children[1]!.tagName, row.children[1]!.textContent])).toEqual([
      ['prompt-instruction', 'prompt-instruction-command', '↑↓', 'SPAN', 'to navigate'],
      ['prompt-instruction', 'prompt-instruction-command', '↵', 'SPAN', 'to use'],
    ]);
    suggest.setInstructions([{ command: 'esc', purpose: 'to dismiss' }]);
    expect(popup(suggest).suggestEl.querySelectorAll('.prompt-instructions')).toHaveLength(1);
    expect(popup(suggest).suggestEl.querySelectorAll('.prompt-instruction')).toHaveLength(1);
  });

  it('does not claim a selection that is not a caret', () => {
    const suggest = new AtSuggest(createFakeApp());
    const editor = fakeEditor('hi @a');
    editor.anchor = { line: 0, ch: 2 };
    suggest.context = {} as O.EditorSuggestContext;
    expect(suggest.trigger(editor, null, true)).toBe(false);
    expect(suggest.context).toBeNull();
    expect(suggest.asked).toEqual([]);
  });

  it('does not claim when onTrigger declines', () => {
    const suggest = new AtSuggest(createFakeApp());
    suggest.context = {} as O.EditorSuggestContext;
    expect(suggest.trigger(fakeEditor('plain'), null, true)).toBe(false);
    expect(suggest.context).toBeNull();
  });

  it('sets the context, with a null file for editors without one, and shows an array result when typed', () => {
    const suggest = new AtSuggest(createFakeApp());
    const editor = fakeEditor('hi @a');
    expect(suggest.trigger(editor, null, true)).toBe(true);
    expect(suggest.context).toEqual({ editor, file: null, start: { line: 0, ch: 4 }, end: { line: 0, ch: 5 }, query: 'a' });
    expect(suggest.asked).toEqual(['a']);
    expect(popup(suggest).isOpen).toBe(true);
    expect(popup(suggest).suggestions.values).toEqual(['ada', 'bob']);
    expect(popup(suggest).suggestEl.isConnected).toBe(true);
    // Placed under the rectangle from the start to the end of the trigger range.
    expect(popup(suggest).lastRect).toEqual({ left: 40, right: 51, top: 20, bottom: 40 });
    const file = fakeFile('A.md');
    suggest.trigger(editor, file, true);
    expect(suggest.context!.file).toBe(file);
  });

  it('claims without asking for suggestions when nothing was typed and the popup is closed', () => {
    const suggest = new AtSuggest(createFakeApp());
    expect(suggest.trigger(fakeEditor('hi @a'), null, false)).toBe(true);
    expect(suggest.context).not.toBeNull();
    expect(suggest.asked).toEqual([]);
    expect(popup(suggest).isOpen).toBe(false);
  });

  it('asks again without typing while the popup is open, and opens it only once', () => {
    const suggest = new AtSuggest(createFakeApp());
    const editor = fakeEditor('hi @a');
    suggest.trigger(editor, null, true);
    editor.line = 'hi @ab';
    editor.cursor = editor.anchor = { line: 0, ch: 6 };
    expect(suggest.trigger(editor, null, false)).toBe(true);
    expect(suggest.asked).toEqual(['a', 'ab']);
    expect(popup(suggest).opens).toBe(1);
  });

  it('returns undefined for a falsy result that is not a promise', () => {
    const suggest = new AtSuggest(createFakeApp());
    suggest.result = null;
    expect(suggest.trigger(fakeEditor('hi @a'), null, true)).toBeUndefined();
    expect(suggest.context).not.toBeNull();
    expect(popup(suggest).isOpen).toBe(false);
  });

  it('closes on an empty list', () => {
    const suggest = new AtSuggest(createFakeApp());
    const editor = fakeEditor('hi @a');
    suggest.trigger(editor, null, true);
    suggest.result = [];
    expect(suggest.trigger(editor, null, true)).toBe(true);
    expect(popup(suggest).isOpen).toBe(false);
    expect(suggest.context).toBeNull();
  });

  it('cuts the list to the limit, and not at all for a limit of 0', () => {
    const suggest = new AtSuggest(createFakeApp());
    const many = Array.from({ length: 150 }, (_, i) => `n${i}`);
    suggest.showSuggestions(many);
    expect(popup(suggest).suggestions.values).toHaveLength(100);
    expect(many).toHaveLength(150);
    suggest.limit = 7;
    suggest.showSuggestions(many);
    expect(popup(suggest).suggestions.values).toEqual(many.slice(0, 7));
    suggest.limit = 0;
    suggest.showSuggestions(many);
    expect(popup(suggest).suggestions.values).toHaveLength(150);
  });

  it('shows a promised list when it arrives, and closes instead when the editor lost focus meanwhile', async () => {
    const suggest = new AtSuggest(createFakeApp());
    const editor = fakeEditor('hi @a');
    suggest.result = Promise.resolve(['late']);
    expect(suggest.trigger(editor, null, true)).toBe(true);
    expect(popup(suggest).isOpen).toBe(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(popup(suggest).isOpen).toBe(true);
    expect(popup(suggest).suggestions.values).toEqual(['late']);

    suggest.result = Promise.resolve(['later']);
    suggest.trigger(editor, null, true);
    editor.focused = false;
    await Promise.resolve();
    await Promise.resolve();
    expect(popup(suggest).isOpen).toBe(false);
    expect(suggest.context).toBeNull();
  });

  it('ignores a promise that resolves falsy, was superseded, or belongs to a closed popup', async () => {
    const suggest = new AtSuggest(createFakeApp());
    const editor = fakeEditor('hi @a');
    let resolveSlow!: (list: string[]) => void;
    suggest.result = new Promise<string[]>((resolve) => (resolveSlow = resolve));
    suggest.trigger(editor, null, true);
    suggest.result = ['fresh'];
    suggest.trigger(editor, null, true);
    resolveSlow(['stale']);
    await Promise.resolve();
    await Promise.resolve();
    expect(popup(suggest).suggestions.values).toEqual(['fresh']);

    suggest.close();
    let resolveClosed!: (list: string[]) => void;
    suggest.result = new Promise<string[]>((resolve) => (resolveClosed = resolve));
    suggest.trigger(editor, null, true);
    suggest.close();
    resolveClosed(['ghost']);
    await Promise.resolve();
    await Promise.resolve();
    expect(popup(suggest).isOpen).toBe(false);

    suggest.result = Promise.resolve(null);
    suggest.trigger(editor, null, true);
    await Promise.resolve();
    await Promise.resolve();
    expect(popup(suggest).isOpen).toBe(false);
  });

  it('logs a rejected promise and stays closed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const suggest = new AtSuggest(createFakeApp());
    suggest.result = Promise.reject(new Error('index not ready'));
    expect(suggest.trigger(fakeEditor('hi @a'), null, true)).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(error).toHaveBeenCalledTimes(1);
    expect(popup(suggest).isOpen).toBe(false);
  });

  it('re-places the popup on request and tolerates an editor that cannot report coordinates', () => {
    const suggest = new AtSuggest(createFakeApp());
    const editor = fakeEditor('hi @a');
    suggest.trigger(editor, null, true);
    popup(suggest).lastRect = null;
    suggest.updatePosition(true);
    expect(popup(suggest).lastRect).toEqual({ left: 40, right: 51, top: 20, bottom: 40 });
    popup(suggest).lastRect = null;
    (editor as any).coordsAtPos = () => null;
    suggest.updatePosition(true);
    expect(popup(suggest).lastRect).toBeNull();
    delete (editor as any).coordsAtPos;
    expect(() => suggest.updatePosition(true)).not.toThrow();
    suggest.close();
    expect(() => suggest.updatePosition(true)).not.toThrow();
  });

  it('clears the context on close', () => {
    const suggest = new AtSuggest(createFakeApp());
    suggest.trigger(fakeEditor('hi @a'), null, true);
    suggest.close();
    expect(suggest.context).toBeNull();
    expect(popup(suggest).isOpen).toBe(false);
    expect(popup(suggest).suggestEl.isConnected).toBe(false);
  });
});

describe('EditorSuggestManager', () => {
  function manager() {
    const app = createFakeApp();
    const m = new EditorSuggestManager(app as any);
    return { app, m };
  }

  it('starts with the four built-in suggests, in order, and nothing open', () => {
    const { app, m } = manager();
    expect(m.app).toBe(app);
    expect(m.currentSuggest).toBeNull();
    expect(m.suggests.map((s) => s.constructor)).toEqual([LinkSuggest, SubpathSuggest, TagSuggest, CalloutSuggest]);
    expect(Array.isArray(m.suggests)).toBe(true);
  });

  it('needs none of the objects that are built after it', () => {
    // Boot constructs the manager before the workspace, the metadata cache and the file manager.
    const bare = { scope: undefined, vault: createFakeApp().vault } as any;
    expect(() => new EditorSuggestManager(bare)).not.toThrow();
  });

  it('appends plugin suggests after the built-ins and removes them by identity', () => {
    const { app, m } = manager();
    const a = new AtSuggest(app), b = new AtSuggest(app);
    m.addSuggest(a);
    m.addSuggest(b);
    expect(m.suggests.slice(4)).toEqual([a, b]);
    m.removeSuggest(a);
    expect(m.suggests.slice(4)).toEqual([b]);
    m.removeSuggest(a);
    expect(m.suggests).toHaveLength(5);
  });

  it('does nothing while the editor has no focus', () => {
    const { app, m } = manager();
    const a = new AtSuggest(app);
    m.addSuggest(a);
    const editor = fakeEditor('hi @a');
    editor.focused = false;
    m.trigger(editor, null, true);
    expect(a.asked).toEqual([]);
    expect(m.currentSuggest).toBeNull();
    // Without a CodeMirror view the editor's own answer counts.
    const plain = fakeEditor('hi @a', 5, false);
    plain.focused = false;
    m.trigger(plain, null, true);
    expect(a.asked).toEqual([]);
    plain.focused = true;
    m.trigger(plain, null, true);
    expect(a.asked).toEqual(['a']);
  });

  it('asks in registration order, lets the first claim win and makes it current when typed', () => {
    const { app, m } = manager();
    const a = new AtSuggest(app), b = new AtSuggest(app);
    m.addSuggest(a);
    m.addSuggest(b);
    const editor = fakeEditor('hi @a');
    m.trigger(editor, null, true);
    expect(a.asked).toEqual(['a']);
    expect(b.asked).toEqual([]);
    expect(b.context).toBeNull();
    expect(m.currentSuggest).toBe(a);
    expect(popup(a).isOpen).toBe(true);
  });

  it('does not make a claimer current without typing', () => {
    const { app, m } = manager();
    const a = new AtSuggest(app);
    m.addSuggest(a);
    m.trigger(fakeEditor('hi @a'), null, false);
    expect(a.context).not.toBeNull();
    expect(m.currentSuggest).toBeNull();
  });

  it('closes the previous suggest when another one takes over', () => {
    const { app, m } = manager();
    const a = new AtSuggest(app);
    class HashSuggest extends AtSuggest {
      onTrigger(cursor: O.EditorPosition, editor: O.Editor): O.EditorSuggestTriggerInfo | null {
        return editor.getLine(0).endsWith('%') ? { start: cursor, end: cursor, query: '' } : null;
      }
    }
    const b = new HashSuggest(app);
    m.addSuggest(a);
    m.addSuggest(b);
    const editor = fakeEditor('hi @a');
    m.trigger(editor, null, true);
    expect(m.currentSuggest).toBe(a);
    editor.line = 'hi %';
    editor.cursor = editor.anchor = { line: 0, ch: 4 };
    m.trigger(editor, null, true);
    expect(popup(a).isOpen).toBe(false);
    expect(m.currentSuggest).toBe(b);
    expect(popup(b).isOpen).toBe(true);
  });

  it('closes the open popup when nobody claims the position any more', () => {
    const { app, m } = manager();
    const a = new AtSuggest(app);
    m.addSuggest(a);
    const editor = fakeEditor('hi @a');
    m.trigger(editor, null, true);
    editor.line = 'hi there';
    editor.cursor = editor.anchor = { line: 0, ch: 8 };
    m.trigger(editor, null, false);
    expect(popup(a).isOpen).toBe(false);
    expect(m.currentSuggest).toBeNull();
  });

  it('closes a suggest before removing it when it is the open one', () => {
    const { app, m } = manager();
    const a = new AtSuggest(app);
    m.addSuggest(a);
    m.trigger(fakeEditor('hi @a'), null, true);
    m.removeSuggest(a);
    expect(popup(a).isOpen).toBe(false);
    expect(m.currentSuggest).toBeNull();
    expect(m.suggests).not.toContain(a);
  });

  it('keeps going past a suggest that throws, and past entries that are no suggests', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, m } = manager();
    class Broken extends AtSuggest {
      onTrigger(): O.EditorSuggestTriggerInfo | null {
        throw new Error('plugin bug');
      }
    }
    class BrokenLater extends AtSuggest {
      getSuggestions(): string[] {
        throw new Error('plugin bug 2');
      }
    }
    const good = new AtSuggest(app);
    m.addSuggest(new Broken(app));
    m.addSuggest(new BrokenLater(app));
    m.suggests.push({} as any);
    m.addSuggest(good);
    m.trigger(fakeEditor('hi @a'), null, true);
    expect(error).toHaveBeenCalledTimes(2);
    expect(m.currentSuggest).toBe(good);
    expect(popup(good).isOpen).toBe(true);
  });

  it('close() closes the current suggest and survives one whose close throws', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, m } = manager();
    const a = new AtSuggest(app);
    m.addSuggest(a);
    m.trigger(fakeEditor('hi @a'), null, true);
    m.close();
    expect(popup(a).isOpen).toBe(false);
    expect(m.currentSuggest).toBeNull();
    m.close();
    m.currentSuggest = { close: () => { throw new Error('x'); } } as any;
    expect(() => m.close()).not.toThrow();
    expect(error).toHaveBeenCalledTimes(1);
  });
});
