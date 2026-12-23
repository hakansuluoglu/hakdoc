import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../workspace/views', () => import('./testing/fake-views'));
vi.mock('../markdown/preview-view', () => import('./testing/fake-preview'));

import { Editor } from './editor';
import { MarkdownEditor } from './edit/markdown-editor';
import { MarkdownEmbed, markdownEmbedCreator } from './markdown-embed';
import { MarkdownEditView, MarkdownView } from './markdown-view';
import { editorInfoField, editorLivePreviewField } from './state-fields';
import { createFakeApp, fakeFile } from './testing/fake-app';
import { createFakeLeaf } from './testing/fake-views';

const views: MarkdownView[] = [];

async function open(text: string, config: Record<string, unknown> = {}, path = 'Notes/One.md') {
  const app = createFakeApp(config);
  app.vault.files.set(path, text);
  Object.assign(app.fileManager, {
    renames: [] as Array<[string, string]>,
    async renameFile(file: { path: string }, newPath: string) {
      (app.fileManager as any).renames.push([file.path, newPath]);
    },
  });
  const leaf = createFakeLeaf(app);
  const view = new MarkdownView(leaf);
  leaf.view = view as any;
  document.body.appendChild(view.containerEl);
  view.load();
  views.push(view);
  await view.setState({ file: path }, { history: false });
  return { app, leaf, view };
}

afterEach(() => {
  for (const view of views.splice(0)) view.unload();
  document.body.empty();
  vi.useRealTimers();
});

describe('MarkdownView shape', () => {
  it('has the observed own properties and accessors', async () => {
    const { view, app } = await open('# One\n\ntext');
    expect(view.getViewType()).toBe('markdown');
    expect(MarkdownView.VIEW_TYPE).toBe('markdown');
    for (const key of ['app', 'leaf', 'containerEl', 'contentEl', 'file', 'data', 'dirty', 'lastSavedData', 'requestSave', 'savePromise', 'isPlaintext', 'fileBeingRenamed', 'modes', 'currentMode', 'editMode', 'sourceMode', 'previewMode', 'scroll', 'showBacklinks', 'rawFrontmatter', 'initialScope', 'inlineTitleEl', 'metadataEditor', 'backlinksEl', 'canDropAnywhere', 'modeButtonEl', 'hoverPopover']) {
      expect(Object.prototype.hasOwnProperty.call(view, key), key).toBe(true);
    }
    // `editor` is a prototype getter, present in every mode.
    expect(Object.prototype.hasOwnProperty.call(view, 'editor')).toBe(false);
    expect(Object.getOwnPropertyDescriptor(MarkdownView.prototype, 'editor')?.get).toBeTypeOf('function');
    expect(view.editor).toBe(view.editMode.editor);
    expect(view.editor instanceof Editor).toBe(true);
    expect(view.modes).toEqual({ source: view.editMode, preview: view.previewMode });
    expect(view.editMode.type).toBe('source');
    expect((view.previewMode as any).type).toBe('preview');
    expect(view.sourceMode).toEqual({ cmEditor: view.editor });
    expect(view.editMode.owner).toBe(view);
    expect(view.editMode.view).toBe(view);
    expect(view.editMode.app).toBe(app);
    expect(view.editMode.cm.state.field(editorInfoField)).toBe(view);
  });

  it('puts the edit component on the three-level class chain', async () => {
    const { view } = await open('x');
    expect(view.editMode instanceof MarkdownEditView).toBe(true);
    expect(Object.getPrototypeOf(MarkdownEditView.prototype)).toBe(MarkdownEditor.prototype);
    expect(MarkdownEditView.length).toBe(1);
  });

  it('builds the DOM of both modes next to each other', async () => {
    const { view } = await open('---\ntags: [a]\n---\nbody');
    expect(view.containerEl.getAttribute('data-type')).toBe('markdown');
    expect(view.containerEl.getAttribute('data-mode')).toBe('source');
    const content = view.contentEl;
    expect(Array.from(content.children).map((el) => el.className.split(' ')[0])).toEqual(['markdown-source-view', 'markdown-reading-view']);
    expect((content.children[1] as HTMLElement).style.display).toBe('none');
    const sizer = view.editMode.sizerEl;
    expect(Array.from(sizer.children).map((el) => el.className.split(' ')[0])).toEqual(['inline-title', 'metadata-container', 'cm-contentContainer', 'embedded-backlinks']);
    expect(view.inlineTitleEl.textContent).toBe('One');
    expect(view.inlineTitleEl.getAttribute('contenteditable')).toBe('true');
    expect(view.editMode.editorEl.hasClass('is-live-preview')).toBe(true);
    expect(view.editMode.editorEl.hasClass('is-readable-line-width')).toBe(true);
    expect(view.editMode.editorEl.hasClass('show-properties')).toBe(true);
    expect(view.modeButtonEl.getAttribute('aria-label')).toBeTruthy();
  });
});

describe('modes and state', () => {
  it('reports Live Preview as mode "source" with source: false', async () => {
    const { view } = await open('text');
    expect(view.getMode()).toBe('source');
    expect(view.getState()).toMatchObject({ file: 'Notes/One.md', mode: 'source', source: false, backlinks: false });
    await view.setState({ file: 'Notes/One.md', mode: 'source', source: true }, { history: false });
    expect(view.editMode.sourceMode).toBe(true);
    expect(view.editMode.cm.state.field(editorLivePreviewField)).toBe(false);
    expect(view.getState().source).toBe(true);
    expect(view.canShowProperties()).toBe(false);
  });

  it('starts in the configured default mode', async () => {
    const { view } = await open('text', { defaultViewMode: 'preview', livePreview: false });
    expect(view.getMode()).toBe('preview');
    expect(view.containerEl.getAttribute('data-mode')).toBe('preview');
    expect(view.editMode.sourceMode).toBe(true);
    expect(view.editor).toBe(view.editMode.editor);
    expect(view.editMode.editorEl.style.display).toBe('none');
    // The title and the properties move into the reading view's header.
    expect(view.inlineTitleEl.parentElement).toBe((view.previewMode as any).headerEl);
  });

  it('toggles the mode through the leaf and carries text, scroll and folds over', async () => {
    const { view, leaf, app } = await open('# A\ntext\n# B\nmore');
    view.editor.setCursor({ line: 0, ch: 0 });
    view.editor.exec('toggleFold');
    view.editor.replaceRange('!', { line: 3, ch: 4 });
    view.onInternalDataChange();
    view.scroll = 2.5;
    view.toggleMode();
    await vi.waitFor(() => expect(view.getMode()).toBe('preview'));
    expect(leaf.viewStates.at(-1)!.state).toMatchObject({ mode: 'preview' });
    const preview = view.previewMode as any;
    expect(preview.text).toBe('# A\ntext\n# B\nmore!');
    expect(preview.scroll).toBe(2.5);
    expect(preview.folds).toEqual({ folds: [{ from: 0, to: 1 }], lines: 4 });
    // Leaving the editor saved the file first.
    expect(app.vault.files.get('Notes/One.md')).toBe('# A\ntext\n# B\nmore!');
    expect(view.containerEl.getAttribute('data-mode')).toBe('preview');
    expect(view.getViewData()).toBe('# A\ntext\n# B\nmore!');
    view.toggleMode();
    await vi.waitFor(() => expect(view.getMode()).toBe('source'));
    expect(view.editMode.editorEl.style.display).toBe('');
    expect(view.inlineTitleEl.parentElement).toBe(view.editMode.sizerEl);
  });
});

describe('data', () => {
  it('recreates the state on setViewData(clear) and diffs otherwise', async () => {
    const { view, app } = await open('one two');
    const state = view.editMode.cm.state;
    view.editor.setCursor({ line: 0, ch: 2 });
    view.setViewData('one 2 two', false);
    expect(view.getViewData()).toBe('one 2 two');
    expect(view.editor.getCursor()).toEqual({ line: 0, ch: 2 });
    expect(app.workspace.triggered.filter((e) => e.name == 'editor-change')).toHaveLength(1);
    view.setViewData('fresh', true);
    expect(view.editMode.cm.state).not.toBe(state);
    expect(view.data).toBe('fresh');
    expect((view.previewMode as any).text).toBe('fresh');
    expect(app.workspace.triggered.filter((e) => e.name == 'editor-change')).toHaveLength(1);
  });

  it('syncs data out of the editor, requests a save 2 s later and fires quick-preview', async () => {
    vi.useFakeTimers();
    const { view, app } = await open('start');
    view.editor.replaceRange(' more', { line: 0, ch: 5 }, undefined, 'input.type');
    vi.advanceTimersByTime(10);
    expect(view.data).toBe('start more');
    expect(view.dirty).toBe(true);
    expect(app.vault.files.get('Notes/One.md')).toBe('start');
    expect(app.workspace.triggered.filter((e) => e.name == 'quick-preview').at(-1)!.args).toEqual([view.file, 'start more']);
    await vi.advanceTimersByTimeAsync(2100);
    expect(app.vault.files.get('Notes/One.md')).toBe('start more');
    expect(view.dirty).toBe(false);
    expect(view.lastSavedData).toBe('start more');
  });

  it('saves when the file is unloaded and keeps the undo history per file', async () => {
    const { view, app } = await open('first file');
    app.vault.files.set('Notes/Two.md', 'second');
    view.editor.replaceRange('!', { line: 0, ch: 10 });
    view.onInternalDataChange();
    await view.setState({ file: 'Notes/Two.md' }, { history: false });
    expect(app.vault.files.get('Notes/One.md')).toBe('first file!');
    expect(view.getViewData()).toBe('second');
    view.editor.undo();
    expect(view.getViewData()).toBe('second');
    await view.setState({ file: 'Notes/One.md' }, { history: false });
    view.editor.undo();
    expect(view.getViewData()).toBe('first file');
  });

  it('applies the cssclasses of the frontmatter and re-applies saved folds', async () => {
    const { view, app } = await open('---\ncssclasses: [wide, cards]\n---\n# A\ntext');
    expect(view.editMode.editorEl.hasClass('wide') && view.editMode.editorEl.hasClass('cards')).toBe(true);
    expect(view.rawFrontmatter).toBe('cssclasses: [wide, cards]\n');
    app.vault.files.set('Notes/Folded.md', '# A\ntext\nmore');
    app.foldManager.saved.set('Notes/Folded.md', { folds: [{ from: 0, to: 2 }], lines: 3 });
    await view.setState({ file: 'Notes/Folded.md' }, { history: false });
    expect(view.editMode.getFoldInfo()).toEqual({ folds: [{ from: 0, to: 2 }], lines: 3 });
    expect(view.editMode.editorEl.hasClass('wide')).toBe(false);
  });

  it('saves folds 500 ms after a fold', async () => {
    vi.useFakeTimers();
    const { view, app } = await open('# A\ntext');
    view.editor.setCursor({ line: 0, ch: 0 });
    view.editor.exec('toggleFold');
    vi.advanceTimersByTime(600);
    expect(app.foldManager.saved.get('Notes/One.md')).toEqual({ folds: [{ from: 0, to: 1 }], lines: 2 });
  });
});

describe('ephemeral state', () => {
  it('reports cursor and scroll, and resolves a subpath to a line', async () => {
    const { view, app } = await open('# Top\ntext\n## Target\nbody');
    app.metadataCache.caches.set('Notes/One.md', {
      headings: [
        { heading: 'Top', level: 1, position: { start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: 5, offset: 5 } } },
        { heading: 'Target', level: 2, position: { start: { line: 2, col: 0, offset: 11 }, end: { line: 2, col: 9, offset: 20 } } },
      ],
    } as any);
    view.editor.setSelection({ line: 1, ch: 0 }, { line: 1, ch: 4 });
    view.scroll = 1;
    expect(view.getEphemeralState()).toMatchObject({ cursor: { from: { line: 1, ch: 0 }, to: { line: 1, ch: 4 } }, scroll: 1 });
    const state: any = { subpath: '#Target' };
    view.setEphemeralState(state);
    expect(state.line).toBe(2);
    expect(view.editor.getCursor()).toEqual({ line: 2, ch: 0 });
    expect(view.editor.hasHighlight('is-flashing')).toBe(true);
  });
});

describe('properties and inline title', () => {
  it('shows the frontmatter as properties and writes edits back into the note', async () => {
    const { view } = await open('---\ntitle: Old\ndone: false\n---\nbody');
    const meta = view.metadataEditor;
    expect(meta.containerEl.getAttribute('data-property-count')).toBe('2');
    expect(Array.from(meta.containerEl.querySelectorAll('.metadata-property')).map((el) => el.getAttribute('data-property-key'))).toEqual(['title', 'done']);
    expect(meta.containerEl.querySelector('.metadata-property-value')!.getAttribute('data-property-type')).toBe('text');
    const input = meta.containerEl.querySelector('.metadata-input-longtext') as HTMLElement;
    input.textContent = 'New';
    input.dispatchEvent(new Event('blur'));
    expect(view.getViewData()).toBe('---\ntitle: New\ndone: false\n---\nbody');
    const checkbox = meta.containerEl.querySelector('input.metadata-input-checkbox') as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change'));
    expect(view.getViewData()).toBe('---\ntitle: New\ndone: true\n---\nbody');
    meta.removeProperty('title');
    meta.removeProperty('done');
    expect(view.getViewData()).toBe('body');
    meta.addProperty();
    expect(view.getViewData()).toBe('---\nproperty:\n---\nbody');
  });

  it('follows edits of the frontmatter text and flags unreadable YAML', async () => {
    vi.useFakeTimers();
    const { view } = await open('---\na: 1\n---\nbody');
    view.editor.replaceRange('b: 2\n', { line: 2, ch: 0 });
    vi.advanceTimersByTime(400);
    expect(Object.keys(view.metadataEditor.properties)).toEqual(['a', 'b']);
    view.editor.replaceRange('  : [broken\n', { line: 1, ch: 0 });
    vi.advanceTimersByTime(400);
    expect(view.metadataEditor.hasError).toBe(true);
    expect(view.metadataEditor.containerEl.hasClass('mod-error')).toBe(true);
    expect(view.editMode.hidesFrontmatter()).toBe(false);
  });

  it('hides the properties in plain source mode and when the setting says so', async () => {
    const { view, app } = await open('---\na: 1\n---\nbody');
    expect(view.canShowProperties()).toBe(true);
    expect(view.metadataEditor.containerEl.style.display).toBe('');
    app.vault.setConfig('propertiesInDocument', 'hidden');
    expect(view.canShowProperties()).toBe(false);
    expect(view.metadataEditor.containerEl.style.display).toBe('none');
    expect(view.editMode.hidesFrontmatter()).toBe(true);
    app.vault.setConfig('propertiesInDocument', 'source');
    expect(view.editMode.hidesFrontmatter()).toBe(false);
  });

  it('renames the file from the inline title and rejects invalid names', async () => {
    const { view, app } = await open('x');
    const renames = (app.fileManager as any).renames as Array<[string, string]>;
    view.inlineTitleEl.textContent = 'Renamed';
    view.inlineTitleEl.dispatchEvent(new Event('blur'));
    await vi.waitFor(() => expect(renames).toEqual([['Notes/One.md', 'Renamed.md']]));
    view.inlineTitleEl.textContent = 'bad/name';
    view.inlineTitleEl.dispatchEvent(new Event('blur'));
    await Promise.resolve();
    expect(renames).toHaveLength(1);
    expect(view.inlineTitleEl.textContent).toBe('One');
  });
});

describe('markdown embed', () => {
  it('survives the sequence Kanban runs in onload, without a file and without touching the vault', () => {
    const app = createFakeApp();
    const read = vi.spyOn(app.vault, 'cachedRead');
    const embed = markdownEmbedCreator({ app, containerEl: createDiv(), state: {} }, null, '') as unknown as MarkdownEmbed;
    embed.load();
    expect(embed.editMode).toBeNull();
    embed.showEditor(); // not editable yet: a no-op
    expect(embed.editMode).toBeNull();
    expect(embed.getMode()).toBe('preview');
    embed.editable = true;
    embed.showEditor();
    expect(embed.editMode).not.toBeNull();
    expect(embed.getMode()).toBe('source');
    const Ctor = Object.getPrototypeOf(Object.getPrototypeOf(embed.editMode)).constructor;
    expect(Ctor).toBe(MarkdownEditor);
    expect(Ctor.length).toBe(3);
    const cm = embed.editMode!.cm;
    embed.unload();
    expect(embed.editMode).toBeNull();
    expect(cm.dom.isConnected).toBe(false);
    expect(read).not.toHaveBeenCalled();

    // What Kanban does afterwards: a subclass of that class with a plain-object owner.
    class CardEditor extends (Ctor as typeof MarkdownEditor) {}
    const owner: any = { app, getMode: () => 'source', scroll: 0, editMode: null, showSearch() {}, toggleMode() {}, onMarkdownScroll() {}, get editor() { return owner.editMode?.editor; }, get file() { return null; }, get path() { return ''; } };
    const card = new CardEditor(app, createDiv(), owner);
    owner.editMode = card;
    card.set('- [ ] card');
    expect(card.cm.state.doc.toString()).toBe('- [ ] card');
    expect(card.cm.state.field(editorInfoField)).toBe(owner);
    card.destroy();
  });

  it('shows the embedded part and writes edits back into the file', async () => {
    const app = createFakeApp();
    app.vault.files.set('Other.md', '---\nk: v\n---\n# A\nbody');
    const containerEl = createDiv();
    const embed = markdownEmbedCreator({ app, containerEl, state: {}, sourcePath: 'Host.md' }, fakeFile('Other.md'), '') as unknown as MarkdownEmbed;
    await embed.load();
    expect(containerEl.className).toBe('markdown-embed inline-embed is-loaded');
    expect(Array.from(containerEl.children).map((el) => el.className)).toEqual(['embed-title markdown-embed-title', 'markdown-embed-content', 'markdown-embed-content', 'markdown-embed-link']);
    expect(embed.text).toBe('# A\nbody');
    embed.editable = true;
    embed.showEditor();
    embed.editMode!.editor.replaceRange('!', { line: 1, ch: 4 });
    embed.showPreview(true);
    expect(embed.editMode).toBeNull();
    await vi.waitFor(() => expect(app.vault.files.get('Other.md')).toBe('---\nk: v\n---\n# A\nbody!'));
    embed.unload();
  });

  it('returns a display-only embed for ctx.displayMode', () => {
    const app = createFakeApp();
    const embed = markdownEmbedCreator({ app, containerEl: createDiv(), state: {}, displayMode: true }, null, '') as unknown as MarkdownEmbed;
    embed.load();
    embed.editable = true;
    embed.showEditor();
    expect(embed.editMode).toBeNull();
    embed.unload();
  });
});
