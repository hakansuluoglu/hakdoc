import type * as O from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../ui/suggest', async () => await import('./fake-popover'));

import { MarkdownEditor } from '../edit/markdown-editor';
import { createFakeApp, createFakeOwner, fakeFile } from '../testing/fake-app';
import { CALLOUT_TYPES, CalloutSuggest } from './callout-suggest';
import { LinkSuggest, type LinkSuggestion } from './link-suggest';
import { SubpathSuggest } from './subpath-suggest';
import { TagSuggest } from './tag-suggest';

/* eslint-disable @typescript-eslint/no-explicit-any */
const editors: MarkdownEditor[] = [];
const click = new MouseEvent('click');

/** A real editor on a fake app; `|` in `text` marks the cursor. */
function setup(text: string, config: Record<string, unknown> = {}) {
  const app = createFakeApp(config);
  const file = fakeFile('Notes/Current.md');
  const owner = createFakeOwner(app, file);
  const editMode = new MarkdownEditor(app, document.body.createDiv(), owner);
  owner.editMode = editMode;
  editors.push(editMode);
  const at = text.indexOf('|');
  editMode.set(at < 0 ? text : text.slice(0, at) + text.slice(at + 1), true);
  const editor = editMode.editor;
  if (at >= 0) editor.setCursor(editor.offsetToPos(at));
  return { app, file, editor };
}

/** Runs `onTrigger` at the cursor and stores the context the way `trigger` does. */
function triggerAt<T>(suggest: { onTrigger(cursor: O.EditorPosition, editor: O.Editor, file: O.TFile | null): O.EditorSuggestTriggerInfo | null; context: O.EditorSuggestContext | null; getSuggestions(context: O.EditorSuggestContext): T[] | Promise<T[]> }, editor: O.Editor, file: O.TFile | null): { info: O.EditorSuggestTriggerInfo | null; list: T[] } {
  const info = suggest.onTrigger(editor.getCursor(), editor, file);
  if (!info) return { info, list: [] };
  suggest.context = { editor, file, ...info } as O.EditorSuggestContext;
  return { info, list: suggest.getSuggestions(suggest.context) as T[] };
}

function row(suggest: { renderSuggestion(value: any, el: HTMLElement): void }, value: unknown): HTMLElement {
  const el = createDiv({ cls: 'suggestion-item' });
  suggest.renderSuggestion(value, el);
  return el;
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.empty();
});

describe('LinkSuggest', () => {
  function vault(app: ReturnType<typeof createFakeApp>): void {
    for (const path of ['Garden/Seed list.md', 'Garden/Soil.md', 'Kitchen/Recipes.md', 'Garden/plot.png']) app.vault.files.set(path, '');
    app.metadataCache.caches.set('Kitchen/Recipes.md', { frontmatter: { aliases: ['Seedy bread', 'Cookbook'] } } as any);
    (app.metadataCache as any).fileToLinktext = (file: O.TFile) => (file.extension == 'md' ? file.basename : file.name);
  }

  it('triggers inside an unclosed [[ or ![[ and gives the text after it as the query', () => {
    const { app, file, editor } = setup('see [[Se| and more');
    const suggest = new LinkSuggest(app);
    expect(suggest.onTrigger(editor.getCursor(), editor, file)).toEqual({ start: { line: 0, ch: 6 }, end: { line: 0, ch: 8 }, query: 'Se' });
    const embed = setup('![[pl|');
    expect(suggest.onTrigger(embed.editor.getCursor(), embed.editor, embed.file)!.query).toBe('pl');
    const empty = setup('[[|]]');
    expect(suggest.onTrigger(empty.editor.getCursor(), empty.editor, empty.file)).toEqual({ start: { line: 0, ch: 2 }, end: { line: 0, ch: 2 }, query: '' });
  });

  it('does not trigger outside a link, in a closed one, or once a sub-path or alias has started', () => {
    const suggest = new LinkSuggest(createFakeApp());
    // No cursor marker here: one of the lines contains a real pipe.
    const check = (line: string, ch: number): unknown => {
      const { editor, file } = setup('');
      editor.setValue(line);
      editor.setCursor({ line: 0, ch });
      return suggest.onTrigger(editor.getCursor(), editor, file);
    };
    expect(check('plain text', 10)).toBeNull();
    expect(check('[single', 7)).toBeNull();
    expect(check('[[Done]] after', 14)).toBeNull();
    expect(check('[[Note#Head', 11)).toBeNull();
    expect(check('[[Note^blk', 10)).toBeNull();
    expect(check('[[Note|alias', 12)).toBeNull();
    // A closed link earlier on the line does not hide a new one.
    expect(check('[[Done]] and [[Ne', 17)).not.toBeNull();
  });

  it('ranks names before paths and offers matching aliases', () => {
    const { app, file, editor } = setup('[[seed|');
    vault(app);
    const suggest = new LinkSuggest(app);
    const { list } = triggerAt<LinkSuggestion>(suggest, editor, file);
    expect(list.map((item) => [item.type, item.file.path, item.alias])).toEqual([
      ['file', 'Garden/Seed list.md', undefined],
      ['alias', 'Kitchen/Recipes.md', 'Seedy bread'],
    ]);
    const byFolder = setup('[[garden|');
    vault(byFolder.app);
    const paths = triggerAt<LinkSuggestion>(new LinkSuggest(byFolder.app), byFolder.editor, byFolder.file).list.map((item) => item.file.path);
    expect(paths.sort()).toEqual(['Garden/Seed list.md', 'Garden/Soil.md', 'Garden/plot.png']);
  });

  it('lists the most recently changed files for an empty query', () => {
    const { app, file, editor } = setup('[[|');
    const stamp = (path: string, mtime: number): O.TFile => Object.assign(fakeFile(path), { stat: { ctime: 0, mtime, size: 0 } });
    app.vault.getFiles = () => [stamp('Old.md', 1), stamp('New.md', 30), stamp('Mid.md', 20)];
    const { list } = triggerAt<LinkSuggestion>(new LinkSuggest(app), editor, file);
    expect(list.map((item) => item.file.path)).toEqual(['New.md', 'Mid.md', 'Old.md']);
  });

  it('renders a row with title and folder note, and an alias row with its target and a flair', () => {
    const app = createFakeApp();
    const suggest = new LinkSuggest(app);
    const fileRow = row(suggest, { type: 'file', file: fakeFile('Garden/Seed list.md'), score: 1, matches: [[0, 4]] });
    expect(fileRow.hasClass('mod-complex')).toBe(true);
    expect(fileRow.querySelector('.suggestion-content > .suggestion-title')!.textContent).toBe('Seed list');
    expect(fileRow.querySelector('.suggestion-title .suggestion-highlight')!.textContent).toBe('Seed');
    expect(fileRow.querySelector('.suggestion-content > .suggestion-note')!.textContent).toBe('Garden');
    expect(fileRow.querySelector('.suggestion-aux')).toBeNull();
    const image = row(suggest, { type: 'file', file: fakeFile('plot.png'), score: 1, matches: null });
    expect(image.querySelector('.suggestion-title')!.textContent).toBe('plot.png');
    expect(image.querySelector('.suggestion-note')).toBeNull();
    const aliasRow = row(suggest, { type: 'alias', file: fakeFile('Kitchen/Recipes.md'), alias: 'Cookbook', score: 1, matches: null });
    expect(aliasRow.querySelector('.suggestion-title')!.textContent).toBe('Cookbook');
    expect(aliasRow.querySelector('.suggestion-note')!.textContent).toBe('Kitchen/Recipes');
    expect(aliasRow.querySelector('.suggestion-aux > .suggestion-flair')!.getAttribute('aria-label')).toBe('Alias');
  });

  it('writes the link text, closes the brackets and puts the cursor after them', () => {
    const { app, file, editor } = setup('see [[se| now');
    vault(app);
    const suggest = new LinkSuggest(app);
    const { list } = triggerAt<LinkSuggestion>(suggest, editor, file);
    suggest.selectSuggestion(list[0]!, click);
    expect(editor.getValue()).toBe('see [[Seed list]] now');
    expect(editor.getCursor()).toEqual({ line: 0, ch: 17 });
    expect(suggest.context).toBeNull();
    // One undo step.
    editor.undo();
    expect(editor.getValue()).toBe('see [[se now');
  });

  it('keeps existing closing brackets and writes the alias form for an alias', () => {
    const { app, file, editor } = setup('[[cook|]] tail');
    vault(app);
    const suggest = new LinkSuggest(app);
    const { list } = triggerAt<LinkSuggestion>(suggest, editor, file);
    expect(list[0]!.type).toBe('alias');
    suggest.selectSuggestion(list[0]!, click);
    expect(editor.getValue()).toBe('[[Recipes|Cookbook]] tail');
    expect(editor.getCursor()).toEqual({ line: 0, ch: 20 });
  });

  it('keeps the ! of an embed', () => {
    const { app, file, editor } = setup('![[plot|');
    vault(app);
    const suggest = new LinkSuggest(app);
    suggest.selectSuggestion(triggerAt<LinkSuggestion>(suggest, editor, file).list[0]!, click);
    expect(editor.getValue()).toBe('![[plot.png]]');
  });

  it('falls back to the file name when the cache cannot produce link text', () => {
    const { app, file, editor } = setup('[[soil|');
    app.vault.files.set('Garden/Soil.md', '');
    const suggest = new LinkSuggest(app);
    suggest.selectSuggestion(triggerAt<LinkSuggestion>(suggest, editor, file).list[0]!, click);
    expect(editor.getValue()).toBe('[[Soil]]');
  });

  it('replaces the whole [[… with a Markdown link when that is the link format', () => {
    const { app, file, editor } = setup('see [[soil|]] and ![[plot', { useMarkdownLinks: true });
    vault(app);
    app.fileManager.generateMarkdownLink = (target: { path: string }) => (target.path.endsWith('.md') ? `[Soil](Garden/Soil.md)` : `![](Garden/plot.png)`);
    const suggest = new LinkSuggest(app);
    suggest.selectSuggestion(triggerAt<LinkSuggestion>(suggest, editor, file).list[0]!, click);
    expect(editor.getValue()).toBe('see [Soil](Garden/Soil.md) and ![[plot');
    expect(editor.getCursor()).toEqual({ line: 0, ch: 26 });
    editor.setCursor({ line: 0, ch: editor.getLine(0).length });
    suggest.selectSuggestion(triggerAt<LinkSuggestion>(suggest, editor, file).list[0]!, click);
    expect(editor.getValue()).toBe('see [Soil](Garden/Soil.md) and ![](Garden/plot.png)');
  });

  it('does nothing when selected without a context', () => {
    const { app, editor } = setup('text');
    const suggest = new LinkSuggest(app);
    suggest.selectSuggestion({ type: 'file', file: fakeFile('A.md'), score: 0, matches: null }, click);
    expect(editor.getValue()).toBe('text');
  });
});

describe('SubpathSuggest', () => {
  function vault(app: ReturnType<typeof createFakeApp>): void {
    app.vault.files.set('Garden/Seed list.md', '');
    app.metadataCache.caches.set('Garden/Seed list.md', {
      headings: [{ heading: 'Spring', level: 1 }, { heading: 'Late: summer | beds', level: 2 }, { heading: 'Autumn', level: 2 }],
      blocks: { 'bed-1': { id: 'bed-1' }, row2: { id: 'row2' } },
    } as any);
    app.metadataCache.caches.set('Notes/Current.md', { headings: [{ heading: 'Here', level: 3 }], blocks: { own: { id: 'own' } } } as any);
  }

  it('triggers for headings and blocks, the range starting at the marker', () => {
    const suggest = new SubpathSuggest(createFakeApp());
    const heading = setup('[[Seed list#Sp|');
    expect(suggest.onTrigger(heading.editor.getCursor(), heading.editor, heading.file)).toEqual({ start: { line: 0, ch: 11 }, end: { line: 0, ch: 14 }, query: 'Sp' });
    expect([suggest.target, suggest.mode]).toEqual(['Seed list', 'heading']);
    const block = setup('[[Seed list^be|');
    expect(suggest.onTrigger(block.editor.getCursor(), block.editor, block.file)!.query).toBe('be');
    expect(suggest.mode).toBe('block');
    const hashBlock = setup('![[Seed list#^|');
    expect(suggest.onTrigger(hashBlock.editor.getCursor(), hashBlock.editor, hashBlock.file)).toEqual({ start: { line: 0, ch: 12 }, end: { line: 0, ch: 14 }, query: '' });
    expect(suggest.mode).toBe('block');
    const own = setup('[[#He|');
    expect(suggest.onTrigger(own.editor.getCursor(), own.editor, own.file)!.query).toBe('He');
    expect(suggest.target).toBe('');
  });

  it('does not trigger without a marker, outside a link, or after a pipe', () => {
    const suggest = new SubpathSuggest(createFakeApp());
    for (const text of ['[[Seed list|', 'Seed list#Sp|', '[[Seed list#Spring]] x|']) {
      const { editor, file } = setup(text);
      expect(suggest.onTrigger(editor.getCursor(), editor, file), text).toBeNull();
    }
    const { editor, file } = setup('[[Seed#a');
    editor.replaceRange('|x', { line: 0, ch: 8 });
    editor.setCursor({ line: 0, ch: 10 });
    expect(suggest.onTrigger(editor.getCursor(), editor, file)).toBeNull();
  });

  it('lists the headings of the target in note order, filtered by the query', () => {
    const { app, file, editor } = setup('[[Seed list#|');
    vault(app);
    const suggest = new SubpathSuggest(app);
    expect(triggerAt(suggest, editor, file).list.map((item) => [item.type, item.text, item.level])).toEqual([
      ['heading', 'Spring', 1],
      ['heading', 'Late: summer | beds', 2],
      ['heading', 'Autumn', 2],
    ]);
    const filtered = setup('[[Seed list#aut|');
    vault(filtered.app);
    expect(triggerAt(new SubpathSuggest(filtered.app), filtered.editor, filtered.file).list.map((item) => item.text)).toEqual(['Autumn']);
  });

  it('lists block ids, and uses the current note for an empty target', () => {
    const { app, file, editor } = setup('[[Seed list^|');
    vault(app);
    expect(triggerAt(new SubpathSuggest(app), editor, file).list.map((item) => [item.type, item.text])).toEqual([
      ['block', 'bed-1'],
      ['block', 'row2'],
    ]);
    const own = setup('[[#|');
    vault(own.app);
    expect(triggerAt(new SubpathSuggest(own.app), own.editor, own.file).list.map((item) => item.text)).toEqual(['Here']);
    const ownBlock = setup('[[^|');
    vault(ownBlock.app);
    expect(triggerAt(new SubpathSuggest(ownBlock.app), ownBlock.editor, ownBlock.file).list.map((item) => item.text)).toEqual(['own']);
  });

  it('offers nothing for a target that does not resolve or has no cache', () => {
    const { app, file, editor } = setup('[[Nowhere#|');
    vault(app);
    expect(triggerAt(new SubpathSuggest(app), editor, file).list).toEqual([]);
    const noFile = setup('[[#|');
    expect(triggerAt(new SubpathSuggest(noFile.app), noFile.editor, null).list).toEqual([]);
  });

  it('renders the heading level and a block flair', () => {
    const suggest = new SubpathSuggest(createFakeApp());
    const heading = row(suggest, { type: 'heading', text: 'Spring', level: 2, score: 0, matches: null });
    expect(heading.querySelector('.suggestion-title')!.textContent).toBe('Spring');
    expect(heading.querySelector('.suggestion-flair')!.textContent).toBe('H2');
    expect(heading.querySelector('.suggestion-flair')!.getAttribute('aria-label')).toBe('Heading level 2');
    const block = row(suggest, { type: 'block', text: 'bed-1', score: 0, matches: null });
    expect(block.querySelector('.suggestion-flair')!.getAttribute('aria-label')).toBe('Block');
  });

  it('writes #Heading with link-unsafe characters removed, and #^id for a block', () => {
    const { app, file, editor } = setup('a [[Seed list#la| b');
    vault(app);
    const suggest = new SubpathSuggest(app);
    const { list } = triggerAt(suggest, editor, file);
    suggest.selectSuggestion(list[0]!, click);
    expect(editor.getValue()).toBe('a [[Seed list#Late summer beds]] b');
    expect(editor.getCursor()).toEqual({ line: 0, ch: 32 });
    expect(suggest.context).toBeNull();

    const block = setup('[[Seed list^ro|]]');
    vault(block.app);
    const blockSuggest = new SubpathSuggest(block.app);
    blockSuggest.selectSuggestion(triggerAt(blockSuggest, block.editor, block.file).list[0]!, click);
    expect(block.editor.getValue()).toBe('[[Seed list#^row2]]');
    expect(block.editor.getCursor()).toEqual({ line: 0, ch: 19 });
  });
});

describe('TagSuggest', () => {
  it('triggers on # at line start or after white space', () => {
    const suggest = new TagSuggest(createFakeApp());
    const start = setup('#ga|');
    expect(suggest.onTrigger(start.editor.getCursor(), start.editor, start.file)).toEqual({ start: { line: 0, ch: 1 }, end: { line: 0, ch: 3 }, query: 'ga' });
    const mid = setup('about #area/no| more');
    expect(suggest.onTrigger(mid.editor.getCursor(), mid.editor, mid.file)).toEqual({ start: { line: 0, ch: 7 }, end: { line: 0, ch: 14 }, query: 'area/no' });
    const bare = setup('about #|');
    expect(suggest.onTrigger(bare.editor.getCursor(), bare.editor, bare.file)!.query).toBe('');
    const unicode = setup('#çalış|');
    expect(suggest.onTrigger(unicode.editor.getCursor(), unicode.editor, unicode.file)!.query).toBe('çalış');
  });

  it('does not trigger inside a word, a link, code, a heading marker or after punctuation', () => {
    const suggest = new TagSuggest(createFakeApp());
    for (const text of ['word#ta|', '[[Note#he|', 'a `#co|` b', '# |', '## Title|', '#tag.|', '```\n#include|\n```', '---\nkey: #va|\n---', 'x $#ma|$']) {
      const { editor, file } = setup(text);
      expect(suggest.onTrigger(editor.getCursor(), editor, file), text).toBeNull();
    }
  });

  it('ranks the tags of the vault and lists the most used first for an empty query', () => {
    const { app, file, editor } = setup('#|');
    (app.metadataCache as any).getTags = () => ({ '#garden': 5, '#garden/beds': 2, '#kitchen': 9 });
    const suggest = new TagSuggest(app);
    expect(triggerAt(suggest, editor, file).list.map((item) => [item.tag, item.count])).toEqual([
      ['kitchen', 9],
      ['garden', 5],
      ['garden/beds', 2],
    ]);
    const typed = setup('#gar|');
    (typed.app.metadataCache as any).getTags = () => ({ '#garden': 5, '#garden/beds': 2, '#kitchen': 9 });
    expect(triggerAt(new TagSuggest(typed.app), typed.editor, typed.file).list.map((item) => item.tag)).toEqual(['garden', 'garden/beds']);
  });

  it('collects tags from the file caches when the cache has no tag index, once per note', () => {
    const { app, file, editor } = setup('#|');
    app.vault.files.set('A.md', '');
    app.vault.files.set('B.md', '');
    app.vault.files.set('C.md', '');
    app.metadataCache.caches.set('A.md', { tags: [{ tag: '#herb' }, { tag: '#herb' }], frontmatter: { tags: ['seed'] } } as any);
    app.metadataCache.caches.set('B.md', { tags: [{ tag: '#herb' }] } as any);
    const list = triggerAt(new TagSuggest(app), editor, file).list;
    expect(list.map((item) => [item.tag, item.count])).toEqual([
      ['herb', 2],
      ['seed', 1],
    ]);
  });

  it('renders the tag and its count', () => {
    const el = row(new TagSuggest(createFakeApp()), { tag: 'garden/beds', count: 2, score: 0, matches: null });
    expect(el.querySelector('.suggestion-title')!.textContent).toBe('garden/beds');
    expect(el.querySelector('.suggestion-flair')!.textContent).toBe('2');
  });

  it('replaces the tag text, keeps the # and adds a space', () => {
    const { app, file, editor } = setup('about #ga|');
    (app.metadataCache as any).getTags = () => ({ '#garden': 1 });
    const suggest = new TagSuggest(app);
    suggest.selectSuggestion(triggerAt(suggest, editor, file).list[0]!, click);
    expect(editor.getValue()).toBe('about #garden ');
    expect(editor.getCursor()).toEqual({ line: 0, ch: 14 });
    expect(suggest.context).toBeNull();
  });

  it('replaces the rest of a tag the cursor is inside and does not double the space', () => {
    const { app, file, editor } = setup('#ga|rd text');
    (app.metadataCache as any).getTags = () => ({ '#garden/beds': 1 });
    const suggest = new TagSuggest(app);
    suggest.selectSuggestion(triggerAt(suggest, editor, file).list[0]!, click);
    expect(editor.getValue()).toBe('#garden/beds text');
    expect(editor.getCursor()).toEqual({ line: 0, ch: 13 });
  });
});

describe('CalloutSuggest', () => {
  it('triggers on a quote line that starts a callout marker, also nested', () => {
    const suggest = new CalloutSuggest(createFakeApp());
    const one = setup('> [!wa|');
    expect(suggest.onTrigger(one.editor.getCursor(), one.editor, one.file)).toEqual({ start: { line: 0, ch: 2 }, end: { line: 0, ch: 6 }, query: 'wa' });
    const nested = setup('> > [!|');
    expect(suggest.onTrigger(nested.editor.getCursor(), nested.editor, nested.file)).toEqual({ start: { line: 0, ch: 4 }, end: { line: 0, ch: 6 }, query: '' });
    const tight = setup('>[!n|');
    expect(suggest.onTrigger(tight.editor.getCursor(), tight.editor, tight.file)!.query).toBe('n');
  });

  it('does not trigger outside a quote, after the marker was closed, or after text', () => {
    const suggest = new CalloutSuggest(createFakeApp());
    for (const text of ['[!no|', '> [!note] ti|', '> text [!no|', '> [ !no|']) {
      const { editor, file } = setup(text);
      expect(suggest.onTrigger(editor.getCursor(), editor, file), text).toBeNull();
    }
  });

  it('offers every built-in type, and the ones that start with the query first', () => {
    const { app, file, editor } = setup('> [!|');
    const suggest = new CalloutSuggest(app);
    expect(triggerAt(suggest, editor, file).list.map((item) => item.type)).toEqual([...CALLOUT_TYPES]);
    expect(CALLOUT_TYPES).toHaveLength(27);
    const typed = setup('> [!da|');
    const types = triggerAt(new CalloutSuggest(typed.app), typed.editor, typed.file).list.map((item) => item.type);
    expect(types[0]).toBe('danger');
    const none = setup('> [!zzz|');
    expect(triggerAt(new CalloutSuggest(none.app), none.editor, none.file).list).toEqual([]);
  });

  it('writes [!type] and a space, taking over an auto-paired closing bracket', () => {
    const { app, file, editor } = setup('> [!wa|');
    const suggest = new CalloutSuggest(app);
    const { list } = triggerAt(suggest, editor, file);
    suggest.selectSuggestion(list.find((item) => item.type == 'warning')!, click);
    expect(editor.getValue()).toBe('> [!warning] ');
    expect(editor.getCursor()).toEqual({ line: 0, ch: 13 });
    expect(suggest.context).toBeNull();

    const paired = setup('> [!ti|] Title');
    const second = new CalloutSuggest(paired.app);
    second.selectSuggestion(triggerAt(second, paired.editor, paired.file).list.find((item) => item.type == 'tip')!, click);
    expect(paired.editor.getValue()).toBe('> [!tip] Title');
    expect(paired.editor.getCursor()).toEqual({ line: 0, ch: 9 });
  });

  it('renders the type name', () => {
    expect(row(new CalloutSuggest(createFakeApp()), { type: 'tip', score: 0, matches: null }).querySelector('.suggestion-title')!.textContent).toBe('tip');
  });
});
