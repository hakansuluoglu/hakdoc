import type * as O from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform } from '../base/platform';
import type { AppInternal } from '../internal';
import { registerEditorCommands, type EditorCommand } from './commands';
import { MarkdownEditor } from './edit/markdown-editor';
import { createFakeApp, createFakeOwner, fakeFile } from './testing/fake-app';

// The view class is being written elsewhere; the commands only use it as the key of
// `getActiveViewOfType`.
vi.mock('./markdown-view', () => ({ MarkdownView: class MarkdownView {} }));

const DESKTOP_IDS = [
  'save-file', 'download-attachments', 'follow-link', 'open-link-in-new-leaf', 'open-link-in-new-split',
  'focus-top', 'focus-bottom', 'focus-left', 'focus-right', 'rename-heading', 'toggle-readable-line-length',
  'toggle-line-numbers', 'toggle-source', 'open-search', 'open-search-replace', 'focus', 'toggle-fold-properties',
  'toggle-fold', 'fold-all', 'unfold-all', 'fold-less', 'fold-more', 'insert-wikilink', 'insert-embed', 'insert-link',
  'insert-tag', 'set-heading', 'set-heading-0', 'set-heading-1', 'set-heading-2', 'set-heading-3', 'set-heading-4',
  'set-heading-5', 'set-heading-6', 'toggle-bold', 'toggle-italics', 'toggle-strikethrough', 'toggle-highlight',
  'toggle-highlight-red', 'toggle-highlight-orange', 'toggle-highlight-yellow', 'toggle-highlight-green',
  'toggle-highlight-blue', 'toggle-highlight-purple', 'toggle-code', 'toggle-inline-math', 'toggle-blockquote',
  'toggle-comments', 'clear-formatting', 'toggle-bullet-list', 'toggle-numbered-list', 'toggle-checklist-status',
  'cycle-list-checklist', 'insert-callout', 'insert-codeblock', 'insert-horizontal-rule', 'insert-mathblock',
  'insert-table', 'insert-footnote', 'indent-list', 'unindent-list', 'swap-line-up', 'swap-line-down', 'attach-file',
  'delete-paragraph', 'add-cursor-below', 'add-cursor-above', 'toggle-spellcheck', 'table-row-before', 'table-row-after',
  'table-row-up', 'table-row-down', 'table-row-copy', 'table-row-delete', 'table-col-before', 'table-col-after',
  'table-col-left', 'table-col-right', 'table-col-copy', 'table-col-delete', 'table-col-align-left',
  'table-col-align-center', 'table-col-align-right', 'context-menu',
];
const MOBILE_IDS = [
  'undo', 'redo', 'move-caret-up', 'move-caret-down', 'move-caret-left', 'move-caret-right', 'go-start', 'go-end',
  'toggle-keyboard', 'configure-toolbar', 'cut', 'copy', 'paste',
];

const editors: MarkdownEditor[] = [];

/** The fake workspace, without the public typings of the real one. */
function loose(app: { workspace: unknown }): { activeEditor: unknown; getActiveViewOfType(type: unknown): unknown } {
  return app.workspace as { activeEditor: unknown; getActiveViewOfType(type: unknown): unknown };
}

function setup(text = '', config: Record<string, unknown> = {}) {
  const app = createFakeApp({ livePreview: false, ...config });
  registerEditorCommands(app as unknown as AppInternal);
  const owner = createFakeOwner(app, fakeFile('Notes/One.md'));
  const editMode = new MarkdownEditor(app, document.body.createDiv(), owner);
  owner.editMode = editMode;
  editors.push(editMode);
  editMode.set(text, true);
  loose(app).activeEditor = owner;
  const command = (id: string): EditorCommand => app.commands.commands[`editor:${id}`] as EditorCommand;
  const run = (id: string): boolean => app.commands.executeCommandById(`editor:${id}`);
  return { app, owner, editMode, editor: editMode.editor, command, run };
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.empty();
  vi.restoreAllMocks();
});

describe('registration', () => {
  it('registers exactly the documented ids', () => {
    const { app } = setup();
    expect(DESKTOP_IDS).toHaveLength(84); // the 85 desktop ids minus the pop-out window one
    const expected = [...DESKTOP_IDS, ...MOBILE_IDS].map((id) => `editor:${id}`).sort();
    expect(Object.keys(app.commands.commands).sort()).toEqual(expected);
    expect(app.commands.commands['editor:open-link-in-new-window']).toBeUndefined();
    for (const command of Object.values(app.commands.commands)) {
      expect(command.name, command.id).toBeTruthy();
      expect(command.icon, command.id).toBeTruthy();
    }
  });

  it('gives each command the documented kind', () => {
    const { command } = setup();
    const kind = (id: string): string => {
      const c = command(id);
      return c.editorCheckCallback ? 'EC' : c.editorCallback ? 'E' : c.checkCallback ? 'CC' : c.callback ? 'C' : '?';
    };
    const kinds: Record<string, string[]> = {
      CC: ['save-file', 'download-attachments', 'follow-link', 'open-link-in-new-leaf', 'open-link-in-new-split', 'focus-top', 'focus-bottom', 'focus-left', 'focus-right', 'toggle-source', 'open-search', 'open-search-replace', 'focus', 'toggle-fold-properties'],
      C: ['toggle-readable-line-length', 'toggle-line-numbers', 'toggle-spellcheck'],
      EC: ['rename-heading', 'toggle-fold', 'fold-all', 'unfold-all', 'toggle-blockquote', 'clear-formatting', 'toggle-bullet-list', 'toggle-numbered-list', 'toggle-checklist-status', 'cycle-list-checklist', 'insert-callout', 'insert-codeblock', 'add-cursor-below', 'add-cursor-above', 'table-row-before', 'table-col-align-right'],
      E: ['fold-less', 'fold-more', 'insert-wikilink', 'insert-embed', 'insert-link', 'insert-tag', 'set-heading', 'set-heading-0', 'set-heading-6', 'toggle-bold', 'toggle-italics', 'toggle-strikethrough', 'toggle-highlight', 'toggle-highlight-red', 'toggle-code', 'toggle-inline-math', 'toggle-comments', 'insert-horizontal-rule', 'insert-mathblock', 'insert-table', 'insert-footnote', 'indent-list', 'unindent-list', 'swap-line-up', 'swap-line-down', 'attach-file', 'delete-paragraph', 'context-menu'],
    };
    for (const [expected, ids] of Object.entries(kinds)) for (const id of ids) expect(kind(id), id).toBe(expected);
  });

  it('sets the default hotkeys, flags and repeatable marks', () => {
    const { command, app } = setup();
    const hotkeys: Record<string, O.Hotkey[]> = {
      'save-file': [{ modifiers: ['Mod'], key: 'S' }],
      'follow-link': [{ modifiers: ['Alt'], key: 'Enter' }],
      'open-link-in-new-leaf': [{ modifiers: ['Mod'], key: 'Enter' }],
      'open-link-in-new-split': [{ modifiers: ['Mod', 'Alt'], key: 'Enter' }],
      'open-search': [{ modifiers: ['Mod'], key: 'F' }],
      'insert-link': [{ modifiers: ['Mod'], key: 'K' }],
      'toggle-bold': [{ modifiers: ['Mod'], key: 'B' }],
      'toggle-italics': [{ modifiers: ['Mod'], key: 'I' }],
      'toggle-comments': [{ modifiers: ['Mod'], key: '/' }],
      'toggle-checklist-status': [{ modifiers: ['Mod'], key: 'l' }],
      'delete-paragraph': [{ modifiers: ['Mod'], key: 'D' }],
    };
    for (const [id, expected] of Object.entries(hotkeys)) expect(command(id).hotkeys, id).toEqual(expected);
    const withHotkeys = Object.values(app.commands.commands).filter((c) => c.hotkeys?.length).map((c) => c.id).sort();
    expect(withHotkeys).toEqual([...Object.keys(hotkeys), 'open-search-replace'].map((id) => `editor:${id}`).sort());

    expect(command('toggle-fold').allowProperties).toBe(true);
    expect(command('toggle-fold').allowPreview).toBeUndefined();
    for (const id of ['fold-all', 'unfold-all']) {
      expect(command(id).allowPreview).toBe(true);
      expect(command(id).allowProperties).toBe(true);
    }
    const repeatable = Object.values(app.commands.commands).filter((c) => c.repeatable && !c.mobileOnly).map((c) => c.id).sort();
    expect(repeatable).toEqual(['editor:add-cursor-above', 'editor:add-cursor-below', 'editor:delete-paragraph', 'editor:swap-line-down', 'editor:swap-line-up']);
    const mobileOnly = Object.values(app.commands.commands).filter((c) => c.mobileOnly).map((c) => c.id).sort();
    expect(mobileOnly).toEqual(MOBILE_IDS.map((id) => `editor:${id}`).sort());
  });

  it('binds search-and-replace per platform', () => {
    const original = Platform.isMacOS;
    try {
      Platform.isMacOS = true;
      expect(setup().command('open-search-replace').hotkeys).toEqual([{ modifiers: ['Mod', 'Alt'], key: 'F' }]);
      Platform.isMacOS = false;
      expect(setup().command('open-search-replace').hotkeys).toEqual([{ modifiers: ['Mod'], key: 'H' }]);
    } finally {
      Platform.isMacOS = original;
    }
  });
});

describe('formatting commands', () => {
  it('toggles bold around the selection and reports the pressed state', () => {
    const { editMode, editor, run, command } = setup('make this bold');
    editor.setSelection({ line: 0, ch: 5 }, { line: 0, ch: 9 });
    expect(command('toggle-bold').editorIsActive!(editor)).toBe(false);
    run('toggle-bold');
    expect(editMode.get()).toBe('make **this** bold');
    expect(editor.getSelection()).toBe('this');
    expect(command('toggle-bold').editorIsActive!(editor)).toBe(true);
    expect(command('toggle-italics').editorIsActive!(editor)).toBe(false);
    run('toggle-bold');
    expect(editMode.get()).toBe('make this bold');
  });

  it('applies the other inline marks, highlight colours included', () => {
    const { editMode, editor, run, command } = setup('word');
    const select = (): void => editor.setSelection({ line: 0, ch: 0 }, { line: 0, ch: editor.getLine(0).length });
    const cases: Array<[string, string]> = [
      ['toggle-italics', '*word*'],
      ['toggle-strikethrough', '~~word~~'],
      ['toggle-highlight', '==word=='],
      ['toggle-code', '`word`'],
      ['toggle-inline-math', '$word$'],
      ['toggle-comments', '%%word%%'],
      ['toggle-highlight-green', '==\u{1F7E2}word=='],
    ];
    for (const [id, expected] of cases) {
      editMode.set('word', true);
      select();
      run(id);
      expect(editMode.get(), id).toBe(expected);
    }
    editMode.set('a ==lit== b', true);
    editor.setCursor({ line: 0, ch: 5 });
    expect(command('toggle-highlight').editorIsActive!(editor)).toBe(true);
    expect(command('toggle-code').editorIsActive!(editor)).toBe(false);
    editMode.set('**a** and ~~b~~', true);
    select();
    run('clear-formatting');
    expect(editMode.get()).toBe('a and b');
  });

  it('cycles the heading level and sets a fixed one', () => {
    const { editMode, editor, run } = setup('Title');
    editor.setCursor({ line: 0, ch: 2 });
    run('set-heading');
    expect(editMode.get()).toBe('# Title');
    run('set-heading');
    expect(editMode.get()).toBe('## Title');
    run('set-heading-6');
    expect(editMode.get()).toBe('###### Title');
    run('set-heading');
    expect(editMode.get()).toBe('Title');
    run('set-heading-3');
    run('set-heading-0');
    expect(editMode.get()).toBe('Title');
  });

  it('toggles quotes and lists with their pressed predicates', () => {
    const { editMode, editor, run, command } = setup('one\ntwo');
    editor.setSelection({ line: 0, ch: 0 }, { line: 1, ch: 3 });
    run('toggle-bullet-list');
    expect(editMode.get()).toBe('- one\n- two');
    expect(command('toggle-bullet-list').editorIsActive!(editor)).toBe(true);
    expect(command('toggle-numbered-list').editorIsActive!(editor)).toBe(false);
    run('toggle-numbered-list');
    expect(editMode.get()).toBe('1. one\n2. two');
    expect(command('toggle-numbered-list').editorIsActive!(editor)).toBe(true);
    run('toggle-numbered-list');
    expect(editMode.get()).toBe('one\ntwo');
    run('toggle-blockquote');
    expect(editMode.get()).toBe('> one\n> two');
    expect(command('toggle-blockquote').editorIsActive!(editor)).toBe(true);
    run('toggle-blockquote');
    expect(editMode.get()).toBe('one\ntwo');
  });

  it('makes tasks, flips their status and cycles bullet/checkbox', () => {
    const { editMode, editor, run, command } = setup('buy milk');
    editor.setCursor({ line: 0, ch: 3 });
    run('toggle-checklist-status');
    expect(editMode.get()).toBe('- [ ] buy milk');
    expect(command('toggle-checklist-status').editorIsActive!(editor)).toBe(false);
    run('toggle-checklist-status');
    expect(editMode.get()).toBe('- [x] buy milk');
    expect(command('toggle-checklist-status').editorIsActive!(editor)).toBe(true);
    run('toggle-checklist-status');
    expect(editMode.get()).toBe('- [ ] buy milk');
    editMode.set('plain', true);
    editor.setCursor({ line: 0, ch: 1 });
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      run('cycle-list-checklist');
      seen.push(editMode.get());
    }
    expect(seen).toEqual(['- plain', '- [ ] plain', '- [x] plain', 'plain']);
  });

  it('inserts blocks, links and a tag marker', () => {
    const { editMode, editor, run } = setup('');
    run('insert-tag');
    expect(editMode.get()).toBe('#');
    editMode.set('text', true);
    editor.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 4 });
    run('insert-wikilink');
    expect(editMode.get()).toBe('[[text]]');
    editMode.set('text', true);
    editor.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 4 });
    run('insert-embed');
    expect(editMode.get()).toBe('![[text]]');
    editMode.set('text', true);
    editor.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 4 });
    run('insert-link');
    expect(editMode.get()).toBe('[text]()');
    editMode.set('', true);
    run('insert-codeblock');
    expect(editMode.get()).toBe('```\n\n```');
    editMode.set('', true);
    run('insert-mathblock');
    expect(editMode.get()).toBe('$$\n\n$$');
    editMode.set('', true);
    run('insert-table');
    expect(editMode.get()).toContain('| --- | --- |');
    editMode.set('', true);
    run('insert-horizontal-rule');
    expect(editMode.get()).toBe('---\n');
    editMode.set('claim', true);
    editor.setCursor({ line: 0, ch: 5 });
    run('insert-footnote');
    expect(editMode.get()).toBe('claim[^1]\n\n[^1]: ');
    editMode.set('body', true);
    run('insert-callout');
    expect(editMode.get()).toBe('> [!NOTE] Title\n> body');
  });

  it('moves, deletes and indents lines, and adds cursors', () => {
    const { editMode, editor, run } = setup('- a\n- b\n- c');
    editor.setCursor({ line: 0, ch: 2 });
    run('swap-line-down');
    expect(editMode.get()).toBe('- b\n- a\n- c');
    run('swap-line-up');
    expect(editMode.get()).toBe('- a\n- b\n- c');
    editor.setCursor({ line: 1, ch: 2 });
    run('indent-list');
    expect(editMode.get()).toBe('- a\n\t- b\n- c');
    run('unindent-list');
    expect(editMode.get()).toBe('- a\n- b\n- c');
    run('delete-paragraph');
    expect(editMode.get()).toBe('- a\n- c');
    editor.setCursor({ line: 0, ch: 1 });
    run('add-cursor-below');
    expect(editor.listSelections()).toHaveLength(2);
    editor.setCursor({ line: 1, ch: 1 });
    run('add-cursor-above');
    expect(editor.listSelections().map((s) => s.head.line).sort()).toEqual([0, 1]);
  });

  it('folds through the editor commands', () => {
    const { editMode, editor, run } = setup('# A\ntext\n# B\nmore');
    editor.setCursor({ line: 0, ch: 0 });
    run('toggle-fold');
    expect(editMode.getFoldInfo()!.folds).toEqual([{ from: 0, to: 1 }]);
    run('unfold-all');
    expect(editMode.getFoldInfo()!.folds).toEqual([]);
    run('fold-all');
    expect(editMode.getFoldInfo()!.folds).toHaveLength(2);
    run('fold-less');
    expect(editMode.getFoldInfo()!.folds).toEqual([]);
    run('fold-more');
    expect(editMode.getFoldInfo()!.folds).toHaveLength(2);
  });

  it('offers rename-heading only on a heading and selects its text', () => {
    const { editor, command } = setup('## Old name  \nbody');
    editor.setCursor({ line: 1, ch: 0 });
    expect(command('rename-heading').editorCheckCallback!(true, editor, {} as O.MarkdownView)).toBe(false);
    editor.setCursor({ line: 0, ch: 4 });
    expect(command('rename-heading').editorCheckCallback!(true, editor, {} as O.MarkdownView)).toBe(true);
    command('rename-heading').editorCheckCallback!(false, editor, {} as O.MarkdownView);
    expect(editor.getSelection()).toBe('Old name');
  });

  it('keeps the table commands unavailable outside a table cell', () => {
    const { editor, command, editMode } = setup('| a |\n| - |');
    for (const id of DESKTOP_IDS.filter((id) => id.startsWith('table-'))) {
      expect(command(id).editorCheckCallback!(true, editor, {} as O.MarkdownView), id).toBe(false);
    }
    expect(editMode.get()).toBe('| a |\n| - |');
  });

  it('runs the mobile caret, undo and keyboard commands', () => {
    const { editMode, editor, run, command } = setup('one\ntwo');
    editor.setCursor({ line: 1, ch: 3 });
    run('go-start');
    expect(editor.getCursor()).toEqual({ line: 0, ch: 0 });
    run('go-end');
    expect(editor.getCursor()).toEqual({ line: 1, ch: 3 });
    run('move-caret-left');
    expect(editor.getCursor()).toEqual({ line: 1, ch: 2 });
    editor.replaceRange('!', { line: 1, ch: 3 });
    run('undo');
    expect(editMode.get()).toBe('one\ntwo');
    run('redo');
    expect(editMode.get()).toBe('one\ntwo!');
    const focus = vi.spyOn(editor, 'focus').mockImplementation(() => {});
    const blur = vi.spyOn(editor, 'blur').mockImplementation(() => {});
    vi.spyOn(editor, 'hasFocus').mockReturnValue(false);
    command('toggle-keyboard').checkCallback!(false);
    expect(focus).toHaveBeenCalledTimes(1);
    vi.spyOn(editor, 'hasFocus').mockReturnValue(true);
    command('toggle-keyboard').checkCallback!(false);
    expect(blur).toHaveBeenCalledTimes(1);
  });

  it('dispatches a context-menu event at the cursor', () => {
    const { editMode, run } = setup('text');
    const seen: MouseEvent[] = [];
    editMode.cm.contentDOM.addEventListener('contextmenu', (evt) => seen.push(evt as MouseEvent));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    run('context-menu');
    expect(seen).toHaveLength(1);
    expect(seen[0]!.bubbles).toBe(true);
  });
});

describe('view-level commands', () => {
  it('follows the link under the cursor, in place, in a tab or in a split', () => {
    const { app, editor, command } = setup('see [[Other note#Part|alias]] and plain');
    editor.setCursor({ line: 0, ch: 30 });
    expect(command('follow-link').checkCallback!(true)).toBe(false);
    editor.setCursor({ line: 0, ch: 9 });
    expect(command('follow-link').checkCallback!(true)).toBe(true);
    expect(app.workspace.opened).toEqual([]);
    command('follow-link').checkCallback!(false);
    command('open-link-in-new-leaf').checkCallback!(false);
    command('open-link-in-new-split').checkCallback!(false);
    expect(app.workspace.opened).toEqual([
      { linktext: 'Other note#Part', sourcePath: 'Notes/One.md', newLeaf: false },
      { linktext: 'Other note#Part', sourcePath: 'Notes/One.md', newLeaf: 'tab' },
      { linktext: 'Other note#Part', sourcePath: 'Notes/One.md', newLeaf: 'split' },
    ]);
  });

  it('opens an external link in a new browser tab and a tag in the search', () => {
    const { app, editor, command } = setup('go https://example.org/x and #topic');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    editor.setCursor({ line: 0, ch: 8 });
    command('follow-link').checkCallback!(false);
    expect(open).toHaveBeenCalledWith('https://example.org/x', '_blank', 'noopener');
    const queries: string[] = [];
    (app as unknown as { internalPlugins: unknown }).internalPlugins = {
      getPluginById: (id: string) => (id == 'global-search' ? { instance: { openGlobalSearch: (q: string) => void queries.push(q) } } : null),
    };
    editor.setCursor({ line: 0, ch: 32 });
    expect(command('follow-link').checkCallback!(true)).toBe(true);
    command('follow-link').checkCallback!(false);
    expect(queries).toEqual(['tag:#topic']);
  });

  it('is unavailable without an active editor', () => {
    const { app, command } = setup('[[x]]');
    loose(app).activeEditor = null;
    for (const id of ['follow-link', 'open-search', 'toggle-keyboard', 'save-file', 'toggle-source', 'focus', 'toggle-fold-properties', 'focus-left', 'download-attachments']) {
      expect(command(id).checkCallback!(true), id).toBe(false);
    }
  });

  it('flips the editor settings from their defaults', () => {
    const { app, command } = setup();
    command('toggle-line-numbers').callback!();
    expect(app.vault.config.showLineNumber).toBe(true);
    command('toggle-line-numbers').callback!();
    expect(app.vault.config.showLineNumber).toBe(false);
    command('toggle-readable-line-length').callback!();
    expect(app.vault.config.readableLineLength).toBe(false);
    command('toggle-spellcheck').callback!();
    expect(app.vault.config.spellcheck).toBe(false);
  });

  it('saves, searches, focuses and toggles source mode through the active view', () => {
    const { app, command, editor } = setup('text');
    const calls: unknown[] = [];
    const leaf = { setViewState: (state: unknown) => (calls.push(['setViewState', state]), Promise.resolve()) };
    const view = {
      file: fakeFile('Notes/One.md'),
      leaf,
      editor,
      mode: 'source',
      getMode() {
        return this.mode;
      },
      getState: () => ({ file: 'Notes/One.md', mode: 'source', source: false, backlinks: false }),
      save: () => (calls.push('save'), Promise.resolve()),
      showSearch: (replace?: boolean) => void calls.push(['view-search', replace]),
      canShowProperties: () => true,
      metadataEditor: { toggleCollapse: () => void calls.push('collapse') },
    };
    loose(app).getActiveViewOfType = () => view;
    expect(command('save-file').checkCallback!(true)).toBe(true);
    command('save-file').checkCallback!(false);
    command('toggle-source').checkCallback!(false);
    command('toggle-fold-properties').checkCallback!(false);
    const focus = vi.spyOn(editor, 'focus').mockImplementation(() => {});
    command('focus').checkCallback!(false);
    expect(focus).toHaveBeenCalled();
    expect(calls).toEqual([
      'save',
      ['setViewState', { type: 'markdown', state: { file: 'Notes/One.md', mode: 'source', source: true, backlinks: false } }],
      'collapse',
    ]);
    // In reading mode there is no source/live-preview switch.
    view.mode = 'preview';
    expect(command('toggle-source').checkCallback!(true)).toBe(false);

    // Search goes to whatever owns the active editor; a view without an embedded editor answers itself.
    const searched: unknown[] = [];
    (loose(app).activeEditor as { showSearch(replace?: boolean): void }).showSearch = (replace) => void searched.push(replace);
    command('open-search').checkCallback!(false);
    command('open-search-replace').checkCallback!(false);
    expect(searched).toEqual([false, true]);
    loose(app).activeEditor = null;
    command('open-search-replace').checkCallback!(false);
    expect(calls.at(-1)).toEqual(['view-search', true]);
  });

  it('moves the focus to an adjacent tab group when the workspace can', () => {
    const { app, command } = setup();
    const target = { id: 'right-leaf' };
    const calls: unknown[] = [];
    Object.assign(app.workspace, {
      activeLeaf: { id: 'here' },
      getAdjacentLeafInDirection: (_leaf: unknown, direction: string) => (direction == 'right' ? target : null),
      setActiveLeaf: (leaf: unknown, params: unknown) => void calls.push([leaf, params]),
    });
    expect(command('focus-left').checkCallback!(true)).toBe(false);
    expect(command('focus-right').checkCallback!(true)).toBe(true);
    command('focus-right').checkCallback!(false);
    expect(calls).toEqual([[target, { focus: true }]]);
  });

  it('hands picked files to the clipboard manager of the editor', () => {
    const { editMode, run } = setup('');
    const inserted: File[][] = [];
    vi.spyOn(editMode.clipboardManager, 'insertFiles').mockImplementation(async (files) => void inserted.push(files));
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    run('attach-file');
    const input = document.body.querySelector('input[type=file]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.multiple).toBe(true);
    const file = new File(['x'], 'pic.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));
    expect(inserted).toEqual([[file]]);
    expect(document.body.querySelector('input[type=file]')).toBeNull();
  });
});
