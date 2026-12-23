import { language, syntaxTree } from '@codemirror/language';
import { EditorState, StateField } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { editorEditorField, editorInfoField, editorLivePreviewField, editorViewField } from '../state-fields';
import { createFakeApp, createFakeOwner, fakeFile } from '../testing/fake-app';
import { BaseEditor } from './base-editor';
import { MarkdownEditor } from './markdown-editor';

const editors: MarkdownEditor[] = [];

function make(config: Record<string, unknown> = {}, text?: string) {
  const app = createFakeApp(config);
  const containerEl = document.body.createDiv();
  const owner = createFakeOwner(app, fakeFile('Notes/One.md'));
  const editMode = new MarkdownEditor(app, containerEl, owner);
  owner.editMode = editMode;
  editors.push(editMode);
  if (text !== undefined) editMode.set(text, true);
  return { app, containerEl, owner, editMode };
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.empty();
});

describe('class chain and construction', () => {
  it('takes exactly (app, containerEl, owner) at both levels', () => {
    expect(MarkdownEditor.length).toBe(3);
    expect(BaseEditor.length).toBe(3);
    expect(Object.getPrototypeOf(MarkdownEditor)).toBe(BaseEditor);
  });

  it('builds the DOM skeleton and the observed own properties', () => {
    const { editMode, containerEl, owner, app } = make();
    expect(editMode.app).toBe(app);
    expect(editMode.owner).toBe(owner);
    expect(editMode.view).toBe(owner);
    expect(editMode.containerEl).toBe(containerEl);
    expect(editMode.type).toBe('source');
    expect(editMode.editorEl.parentElement).toBe(containerEl);
    expect(editMode.editorEl.className).toBe('markdown-source-view cm-s-obsidian mod-cm6');
    expect(editMode.editor.cm).toBe(editMode.cm);
    expect(editMode.editor.containerEl).toBe(editMode.cm.dom);
    expect(editMode.editor.editorComponent).toBe(editMode);
    expect(editMode.editorSuggest).toBe(app.workspace.editorSuggest);
    const scroller = editMode.cm.scrollDOM;
    expect(editMode.sizerEl.className).toBe('cm-sizer');
    expect(editMode.sizerEl.parentElement).toBe(scroller);
    const container = editMode.sizerEl.querySelector(':scope > .cm-contentContainer')!;
    expect(editMode.cm.contentDOM.parentElement).toBe(container);
    for (const key of ['clipboardManager', 'search', 'cmInit', 'tableCell', 'cursorPopupEl', 'cssClasses', 'parseFrontmatter', 'isScrolling', 'scrollerHeight', 'cleanupFns', 'livePreviewPlugin', 'localExtensions', 'propertiesExtension', 'requestOnInternalDataChange', 'requestSaveFolds', 'sourceMode']) {
      expect(Object.prototype.hasOwnProperty.call(editMode, key), key).toBe(true);
    }
    expect(editMode.file!.path).toBe('Notes/One.md');
    expect(editMode.path).toBe('Notes/One.md');
    expect(editMode.activeCM).toBe(editMode.cm);
  });

  it('reads the default editing mode from the config it was given, also through a proxy', () => {
    expect(make().editMode.sourceMode).toBe(false);
    expect(make({ livePreview: false }).editMode.sourceMode).toBe(true);
    // Kanban hands the component a proxy of `app` whose vault config differs.
    const real = createFakeApp({ showLineNumber: true });
    const proxied = new Proxy(real, {
      get(target, key, receiver) {
        if (key == 'vault') {
          return new Proxy(target.vault, {
            get(vault, k) {
              if (k == 'config') return new Proxy(vault.config, { get: (cfg, name) => (name == 'showLineNumber' ? false : Reflect.get(cfg, name)) });
              const value = Reflect.get(vault, k);
              return typeof value == 'function' ? value.bind(new Proxy(vault, { get: (v, kk) => (kk == 'config' ? new Proxy(v.config, { get: (cfg, name) => (name == 'showLineNumber' ? false : Reflect.get(cfg, name)) }) : Reflect.get(v, kk)) })) : value;
            },
          });
        }
        return Reflect.get(target, key, receiver);
      },
    });
    const editMode = new MarkdownEditor(proxied, document.body.createDiv(), createFakeOwner(proxied));
    editors.push(editMode);
    editMode.set('text');
    expect(editMode.cm.dom.querySelector('.cm-lineNumbers')).toBeNull();
  });
});

describe('set, get and state', () => {
  it('builds the state on the first set whatever `clear` is, and seeds the exported fields', () => {
    const { editMode, owner } = make();
    expect(editMode.cmInit).toBe(false);
    editMode.updateOptions(); // nothing before the first set
    editMode.set('# One\n\ntext');
    expect(editMode.cmInit).toBe(true);
    expect(editMode.get()).toBe('# One\n\ntext');
    const { state } = editMode.cm;
    expect(state.field(editorEditorField)).toBe(editMode.cm);
    expect(state.field(editorInfoField)).toBe(owner);
    expect(editorViewField).toBe(editorInfoField);
    expect(state.field(editorLivePreviewField)).toBe(true);
    expect(state.facet(language)!.name).toBe('hypermd');
    expect(syntaxTree(state).type.name).toBe('Document');
    expect(editMode.cm.contentDOM.getAttribute('data-language')).toBe('hypermd');
  });

  it('applies a later set as one minimal change with userEvent "set"', () => {
    const { editMode, app } = make({}, 'alpha beta gamma');
    const seen: Array<{ from: number; to: number; insert: string; set: boolean }> = [];
    const stateBefore = editMode.cm.state;
    const spy = EditorView.updateListener.of(() => {});
    void spy;
    const original = editMode.cm.dispatch.bind(editMode.cm);
    editMode.cm.dispatch = ((...specs: any[]) => {
      for (const spec of specs) if (spec?.changes) seen.push({ ...spec.changes, set: spec.userEvent == 'set' });
      return (original as any)(...specs);
    }) as typeof editMode.cm.dispatch;
    editMode.editor.setCursor({ line: 0, ch: 3 });
    editMode.set('alpha BETA gamma', false);
    expect(seen).toEqual([{ from: 6, to: 10, insert: 'BETA', set: true }]);
    expect(editMode.get()).toBe('alpha BETA gamma');
    expect(editMode.editor.getCursor()).toEqual({ line: 0, ch: 3 });
    expect(editMode.cm.state).not.toBe(stateBefore);
    // editor-change fires for the diff too.
    expect(app.workspace.triggered.filter((e) => e.name == 'editor-change')).toHaveLength(1);
    editMode.set('alpha BETA gamma', false);
    expect(seen).toHaveLength(1);
  });

  it('recreates the state on clear and does not fire editor-change for it', () => {
    const { editMode, app } = make({}, 'one');
    const before = editMode.cm.state;
    editMode.set('two', true);
    expect(editMode.cm.state).not.toBe(before);
    expect(editMode.get()).toBe('two');
    expect(app.workspace.triggered.filter((e) => e.name == 'editor-change')).toHaveLength(0);
    editMode.clear();
    expect(editMode.get()).toBe('');
  });

  it('keeps the undo history per path across a file switch', () => {
    const { editMode } = make({}, 'one');
    editMode.editor.replaceRange(' more', { line: 0, ch: 3 });
    expect(editMode.get()).toBe('one more');
    editMode.saveHistory();
    editMode.set('other file', true);
    editMode.editor.undo();
    expect(editMode.get()).toBe('other file');
    // Same path, same length: the history comes back.
    editMode.set('one more', true);
    editMode.editor.undo();
    expect(editMode.get()).toBe('one');
  });
});

describe('extension assembly', () => {
  it('re-reads workspace.editorExtensions on updateOptions and recreates plugin fields per state', () => {
    const { editMode, app } = make({}, 'text');
    let created = 0;
    const field = StateField.define<number>({ create: () => ++created, update: (v) => v });
    const plugin = ViewPlugin.fromClass(class {});
    const registered = [field];
    app.workspace.editorExtensions.push(registered);
    expect(editMode.cm.state.field(field, false)).toBeUndefined();
    editMode.updateOptions();
    expect(editMode.cm.state.field(field, false)).toBe(1);
    // Plugins mutate the array they registered and ask for an update.
    registered.push(plugin as never);
    editMode.updateOptions();
    expect(editMode.cm.plugin(plugin)).not.toBeNull();
    editMode.set('next file', true);
    expect(editMode.cm.state.field(field)).toBe(2);
  });

  it('caches the local extensions and lets a subclass add its own', () => {
    class Sub extends MarkdownEditor {
      built = 0;
      buildLocalExtensions() {
        this.built++;
        const extensions = super.buildLocalExtensions();
        extensions.push(EditorState.readOnly.of(true));
        return extensions;
      }
    }
    const app = createFakeApp();
    const sub = new Sub(app, document.body.createDiv(), createFakeOwner(app));
    editors.push(sub);
    sub.set('a');
    sub.set('b', true);
    expect(sub.built).toBe(1);
    expect(sub.localExtensions).not.toBeNull();
    expect(sub.cm.state.readOnly).toBe(true);
    sub.destroy();
    expect(sub.localExtensions).toBeNull();
  });

  it('toggles Live Preview with the field and the class in one go', () => {
    const { editMode } = make({}, 'text');
    expect(editMode.editorEl.hasClass('is-live-preview')).toBe(true);
    editMode.toggleSource();
    expect(editMode.sourceMode).toBe(true);
    expect(editMode.cm.state.field(editorLivePreviewField)).toBe(false);
    expect(editMode.editorEl.hasClass('is-live-preview')).toBe(false);
  });

  it('follows the editor settings live', () => {
    const { editMode, app } = make({ useTab: false, tabSize: 2 }, '- a');
    expect(editMode.cm.state.tabSize).toBe(2);
    expect(editMode.cm.contentDOM.getAttribute('spellcheck')).toBe('true');
    expect(editMode.cm.contentDOM.getAttribute('autocorrect')).toBe('on');
    expect(editMode.cm.contentDOM.getAttribute('autocapitalize')).toBe('on');
    expect(editMode.editorEl.hasClass('is-folding')).toBe(true);
    app.vault.setConfig('tabSize', 8);
    expect(editMode.cm.state.tabSize).toBe(8);
    app.vault.setConfig('spellcheck', false);
    expect(editMode.cm.contentDOM.getAttribute('spellcheck')).toBe('false');
    app.vault.setConfig('showLineNumber', true);
    expect(editMode.cm.dom.querySelector('.cm-contentContainer > .cm-gutters .cm-lineNumbers')).not.toBeNull();
    app.vault.setConfig('foldHeading', false);
    app.vault.setConfig('foldIndent', false);
    expect(editMode.editorEl.hasClass('is-folding')).toBe(false);
    app.vault.setConfig('rightToLeft', true);
    expect(editMode.editorEl.hasClass('is-rtl')).toBe(true);
    expect(editMode.editorEl.getAttribute('dir')).toBe('rtl');
    // With tabs off the unit is four spaces whatever the tab size is.
    editMode.editor.setCursor({ line: 0, ch: 0 });
    editMode.editor.exec('indentMore');
    expect(editMode.get()).toBe('    - a');
  });
});

describe('events', () => {
  it('fires editor-change for every document change with (editor, owner)', () => {
    const { editMode, app, owner } = make({}, 'abc');
    const calls: unknown[][] = [];
    app.workspace.on('editor-change', (...args: unknown[]) => void calls.push(args));
    editMode.editor.setValue('one');
    editMode.editor.replaceRange('!', { line: 0, ch: 3 });
    editMode.editor.setSelection({ line: 0, ch: 0 });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual([editMode.editor, owner]);
    expect(app.workspace.triggered.some((e) => e.name == 'editor-selection-change')).toBe(true);
  });

  it('asks the suggest manager 50 ms after an update, with the typed flag', async () => {
    vi.useFakeTimers();
    try {
      const { editMode, app } = make({}, 'abc');
      const manager = app.workspace.editorSuggest as unknown as { calls: Array<{ typed: boolean }> };
      manager.calls.length = 0;
      editMode.cm.dispatch({ changes: { from: 3, insert: 'd' }, userEvent: 'input.type' });
      editMode.cm.dispatch({ selection: { anchor: 1 } });
      expect(manager.calls).toHaveLength(0);
      vi.advanceTimersByTime(60);
      expect(manager.calls).toEqual([{ typed: true }]);
      editMode.cm.dispatch({ selection: { anchor: 2 } });
      vi.advanceTimersByTime(60);
      expect(manager.calls).toEqual([{ typed: true }, { typed: false }]);
      // A programmatic "set" is not typing.
      editMode.set('abXd', false);
      vi.advanceTimersByTime(60);
      expect(manager.calls.at(-1)).toEqual({ typed: false });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('folds and css classes', () => {
  it('reports and re-applies fold info in 0-based lines', () => {
    const doc = '# A\ntext\nmore\n# B\n- one\n    - two\n- three';
    const { editMode } = make({}, doc);
    editMode.editor.setCursor({ line: 0, ch: 0 });
    editMode.editor.exec('toggleFold');
    expect(editMode.getFoldInfo()).toEqual({ folds: [{ from: 0, to: 2 }], lines: 7 });
    editMode.editor.exec('unfoldAll');
    expect(editMode.getFoldInfo()).toEqual({ folds: [], lines: 7 });
    editMode.applyFoldInfo({ folds: [{ from: 4, to: 5 }], lines: 7 });
    expect(editMode.getFoldInfo()).toEqual({ folds: [{ from: 4, to: 5 }], lines: 7 });
    // A stale line count is ignored.
    editMode.applyFoldInfo({ folds: [{ from: 0, to: 2 }], lines: 99 });
    expect(editMode.getFoldInfo()!.folds).toEqual([{ from: 4, to: 5 }]);
    editMode.editor.exec('foldAll');
    // Every foldable line is folded, nested ones included.
    expect(editMode.getFoldInfo()!.folds.map((f) => f.from)).toEqual([0, 3, 4]);
  });

  it('applies the note css classes and replaces the previous ones', () => {
    const { editMode } = make({}, 'x');
    editMode.setCssClass(['wide', 'cards']);
    expect(editMode.editorEl.hasClass('wide') && editMode.editorEl.hasClass('cards')).toBe(true);
    editMode.setCssClass(['cards']);
    expect(editMode.editorEl.hasClass('wide')).toBe(false);
    expect(editMode.cssClasses).toEqual(['cards']);
  });
});

describe('ephemeral state', () => {
  it('reports the cursor as anchor → head and restores it', () => {
    const { editMode } = make({}, 'one\ntwo\nthree');
    editMode.editor.setSelection({ line: 2, ch: 1 }, { line: 0, ch: 2 });
    expect(editMode.getEphemeralState({})).toEqual({ cursor: { from: { line: 2, ch: 1 }, to: { line: 0, ch: 2 } } });
    editMode.setEphemeralState({ cursor: { from: { line: 1, ch: 0 }, to: { line: 1, ch: 3 } } });
    expect(editMode.editor.getSelection()).toBe('two');
  });

  it('puts the caret at column 0 of a requested line and flashes it', () => {
    const { editMode } = make({}, 'one\ntwo\nthree');
    document.body.appendChild(editMode.containerEl);
    editMode.setEphemeralState({ line: 1 });
    expect(editMode.editor.getCursor()).toEqual({ line: 1, ch: 0 });
    expect(editMode.editor.hasHighlight('is-flashing')).toBe(true);
    editMode.highlightSearchMatches([]);
    expect(editMode.editor.hasHighlight('is-flashing')).toBe(false);
  });
});
