// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as O from 'obsidian';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as I from '../internal';
import { Component } from '../base/component';
import { loadPrismLanguage } from '../base/loaders';
import type { EmbedRegistry } from './embed-registry';
import { MarkdownPreviewView } from './preview-view';
import { MarkdownPreviewRenderer } from './renderer';
import { MarkdownRenderChild } from './render-child';
import { SUPPORT_FILES, createFakeApp, normalizeDom, parseCapture, type FakeApp } from './testing';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, '__fixtures__');
const sources = path.resolve(here, '../../../../shared/markdown/__fixtures__');

interface Harness {
  fake: FakeApp;
  view: MarkdownPreviewView;
  owner: I.MarkdownPreviewOwner & { changes: string[]; scrolls: number };
  /** Sets the text and waits for the render to complete. */
  set(text: string, clear?: boolean): Promise<void>;
  wrappers(): HTMLElement[];
}

function harness(notePath = 'Note.md', files: Record<string, string> = {}): Harness {
  const fake = createFakeApp({ ...SUPPORT_FILES, [notePath]: '', ...files });
  const registry = (fake.app as unknown as { embedRegistry: EmbedRegistry }).embedRegistry;
  registry.unregisterExtension('pdf');
  registry.registerExtension('pdf', (context) => {
    context.containerEl.addClass('pdf-embed');
    return new Component() as never;
  });
  const contentEl = document.body.createDiv({ cls: 'view-content' });
  const owner = {
    app: fake.app,
    file: fake.file(notePath),
    contentEl,
    hoverPopover: null,
    changes: [] as string[],
    scrolls: 0,
    onPreviewDataChange(data: string): void {
      this.changes.push(data);
    },
    onMarkdownScroll(): void {
      this.scrolls++;
    },
  };
  const view = new MarkdownPreviewView(owner);
  return {
    fake,
    view,
    owner,
    async set(text, clear = false) {
      fake.setFile(notePath, text);
      view.set(text, clear);
      await view.whenRendered();
    },
    wrappers: () => Array.from(view.sizerEl.children).filter((el) => !el.matches('.markdown-preview-pusher, .mod-header, .mod-footer')) as HTMLElement[],
  };
}

const registered: O.MarkdownPostProcessor[] = [];
function register(processor: O.MarkdownPostProcessor, sortOrder?: number): O.MarkdownPostProcessor {
  MarkdownPreviewRenderer.registerPostProcessor(processor, sortOrder);
  registered.push(processor);
  return processor;
}

const views: MarkdownPreviewView[] = [];
function tracked(h: Harness): Harness {
  views.push(h.view);
  return h;
}

beforeAll(() => {
  Object.defineProperty(HTMLImageElement.prototype, 'complete', { configurable: true, get: () => true });
});

afterEach(() => {
  for (const processor of registered.splice(0)) MarkdownPreviewRenderer.unregisterPostProcessor(processor);
  for (const language of Object.keys(MarkdownPreviewRenderer.codeBlockPostProcessors)) {
    MarkdownPreviewRenderer.unregisterCodeBlockPostProcessor(language);
  }
  for (const view of views.splice(0)) view.unload();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('view skeleton', () => {
  it('builds the observed structure under the owner content element', () => {
    const { view, owner } = tracked(harness());
    expect(view.containerEl.parentElement).toBe(owner.contentEl);
    expect(view.containerEl.className).toBe('markdown-reading-view');
    const preview = view.containerEl.firstElementChild as HTMLElement;
    expect(preview).toBe(view.previewEl);
    expect(preview.classList.contains('markdown-preview-view')).toBe(true);
    expect(preview.classList.contains('markdown-rendered')).toBe(true);
    expect(preview.getAttribute('tabindex')).toBe('-1');
    expect(Array.from(view.sizerEl.children).map((el) => el.className)).toEqual([
      'markdown-preview-pusher',
      'mod-header mod-ui',
      'mod-footer mod-ui',
    ]);
    expect(view.sizerEl.className).toBe('markdown-preview-sizer markdown-preview-section');
    expect(view.headerEl.childNodes).toHaveLength(0);
    expect(view.footerEl.childNodes).toHaveLength(0);
    expect(view.type).toBe('preview');
    expect(view.docId).toMatch(/^[0-9a-f]{16}$/);
    expect(view.file).toBe(owner.file);
  });

  it('is the class chain MarkdownPreviewView > MarkdownRenderer > MarkdownRenderChild > Component', async () => {
    const { view } = tracked(harness());
    const { MarkdownRenderer } = await import('./renderer');
    expect(view).toBeInstanceOf(MarkdownRenderer);
    expect(view).toBeInstanceOf(MarkdownRenderChild);
    expect(view).toBeInstanceOf(Component);
  });

  it('toggles the option classes from the vault config', () => {
    const h = tracked(harness());
    const classes = (): string[] => Array.from(h.view.previewEl.classList).sort();
    expect(classes()).toEqual(
      ['allow-fold-headings', 'allow-fold-lists', 'is-readable-line-width', 'markdown-preview-view', 'markdown-rendered', 'node-insert-event', 'show-indentation-guide', 'show-properties'].sort(),
    );
    Object.assign(h.fake.config, { readableLineLength: false, foldHeading: false, propertiesInDocument: 'hidden', rightToLeft: true });
    h.fake.vault.trigger('config-changed', 'readableLineLength');
    expect(h.view.previewEl.classList.contains('is-readable-line-width')).toBe(false);
    expect(h.view.previewEl.classList.contains('allow-fold-headings')).toBe(false);
    expect(h.view.previewEl.classList.contains('show-properties')).toBe(false);
    expect(h.view.previewEl.classList.contains('rtl')).toBe(true);
  });

  it('puts cssclasses on the root and takes them off again', async () => {
    const h = tracked(harness());
    await h.set('---\ncssclasses:\n  - wide-page\n  - no-inline-title\n  - has space\n---\n\nText');
    expect(h.view.previewEl.classList.contains('wide-page')).toBe(true);
    expect(h.view.previewEl.classList.contains('no-inline-title')).toBe(true);
    expect(h.view.previewEl.classList.contains('has')).toBe(false);
    await h.set('---\ncssclasses: other\n---\n\nText');
    expect(h.view.previewEl.classList.contains('wide-page')).toBe(false);
    expect(h.view.previewEl.classList.contains('other')).toBe(true);
  });

  it('show and hide set the inline display of the mode root', () => {
    const { view } = tracked(harness());
    view.hide();
    expect(view.containerEl.style.display).toBe('none');
    view.show();
    expect(view.containerEl.style.display).toBe('');
  });
});

describe('sections', () => {
  it('wraps every top-level block, in order, with the class of its first element', async () => {
    const h = tracked(harness());
    await h.set(fs.readFileSync(path.join(sources, '18-sections-all.md'), 'utf8'));
    expect(h.wrappers().map((el) => el.className)).toEqual([
      'el-pre mod-frontmatter mod-ui',
      'el-h1',
      'el-p',
      'el-ul',
      'el-blockquote',
      'el-div',
      'el-pre',
      'el-table',
      'el-div',
      'el-hr',
      'el-div',
      '',
      '',
      '',
      'el-pre',
      'el-p',
      '',
      'el-section',
    ]);
    expect(h.view.get()).toContain('Tail paragraph.');
  });

  it('rebuilds only the sections whose HTML changed and keeps the others, element and all', async () => {
    const h = tracked(harness());
    const calls: string[] = [];
    register((el) => {
      calls.push(el.textContent ?? '');
    });
    await h.set('# Title\n\nFirst paragraph.\n\nSecond paragraph.\n\n- item');
    const before = h.wrappers();
    expect(calls).toHaveLength(4);
    calls.length = 0;

    await h.set('# Title\n\nFirst paragraph.\n\nInserted.\n\nSecond paragraph, edited.\n\n- item');
    const after = h.wrappers();
    expect(after).toHaveLength(5);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(after[4]).toBe(before[3]);
    expect(after[2]).not.toBe(before[2]);
    // Exactly the two new sections were post-processed.
    expect(calls).toEqual(['Inserted.', 'Second paragraph, edited.']);
    expect(before[2]!.isConnected).toBe(false);
  });

  it('gives reused sections their new line range', async () => {
    const h = tracked(harness());
    await h.set('First.\n\nSecond.');
    const second = h.wrappers()[1]!;
    expect(h.view.getSectionInfo(second)).toEqual({ text: 'First.\n\nSecond.', lineStart: 2, lineEnd: 2 });
    await h.set('First.\n\nNew.\n\nMore.\n\nSecond.');
    expect(h.wrappers()[3]).toBe(second);
    expect(h.view.getSectionInfo(second)).toMatchObject({ lineStart: 6, lineEnd: 6 });
  });

  it('rerender(true) rebuilds everything; clear drops everything', async () => {
    const h = tracked(harness());
    let calls = 0;
    register(() => {
      calls++;
    });
    await h.set('One.\n\nTwo.');
    const before = h.wrappers();
    expect(calls).toBe(2);
    h.view.rerender(true);
    await h.view.whenRendered();
    expect(calls).toBe(4);
    expect(h.wrappers()[0]).not.toBe(before[0]);
    expect(h.wrappers().map((el) => el.textContent)).toEqual(['One.', 'Two.']);

    h.view.clear();
    expect(h.wrappers()).toHaveLength(0);
    expect(h.view.get()).toBe('');
    expect(h.view.headerEl.isConnected).toBe(true);
  });

  it('re-renders on post-processor-change', async () => {
    const h = tracked(harness());
    await h.set('Text.');
    const first = h.wrappers()[0];
    const seen: string[] = [];
    register((el) => {
      seen.push(el.className);
    });
    h.fake.workspace.trigger('post-processor-change');
    await h.view.whenRendered();
    expect(seen).toEqual(['el-p']);
    expect(h.wrappers()[0]).not.toBe(first);
  });

  it('re-renders paragraphs when strictLineBreaks changes', async () => {
    const h = tracked(harness());
    await h.set('one\ntwo');
    expect(h.view.sizerEl.querySelectorAll('br')).toHaveLength(1);
    h.fake.config.strictLineBreaks = true;
    h.fake.vault.trigger('config-changed', 'strictLineBreaks');
    await h.view.whenRendered();
    expect(h.view.sizerEl.querySelectorAll('br')).toHaveLength(0);
  });

  it('does not render while hidden and picks up on show', async () => {
    const h = tracked(harness());
    h.view.hide();
    let parsed = 0;
    register(() => {
      parsed++;
    });
    h.view.set('First version.', false);
    h.view.set('Hidden text.', false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.wrappers()).toHaveLength(0);
    // Not even parsed: the editor next door sets the text on every change.
    expect(h.view.sections).toHaveLength(0);
    expect(parsed).toBe(0);
    expect(h.view.get()).toBe('Hidden text.');
    h.view.show();
    await h.view.whenRendered();
    expect(h.wrappers().map((el) => el.textContent)).toEqual(['Hidden text.']);
  });
});

describe('post-processor context in a reading view', () => {
  it('is a plain object with the observed keys, shared by the processors of one section', async () => {
    const h = tracked(harness('folder/Note.md'));
    const seen: Array<{ el: HTMLElement; ctx: Record<string, any>; connected: boolean; cls: string }> = [];
    register((el, ctx) => {
      seen.push({ el, ctx: ctx as never, connected: el.isConnected, cls: el.className });
    }, -100);
    register((el, ctx) => {
      seen.push({ el, ctx: ctx as never, connected: el.isConnected, cls: el.className });
    });
    await h.set('---\nkind: probe\n---\n\n# Heading\n\n```js\nlet a = 1;\n```');
    expect(seen).toHaveLength(6);
    // Per section: the early processor, then the default one, with one context object between them.
    const [early, late] = [seen[0]!, seen[1]!];
    expect(early.ctx).toBe(late.ctx);
    expect(early.el).toBe(late.el);
    expect(seen[2]!.ctx).not.toBe(early.ctx);
    const ctx = early.ctx;
    expect(Object.getPrototypeOf(ctx)).toBe(Object.prototype);
    expect(Object.keys(ctx).sort()).toEqual(['addChild', 'containerEl', 'docId', 'el', 'frontmatter', 'getSectionInfo', 'promises', 'replace', 'sourcePath'].sort());
    expect(ctx.docId).toBe(h.view.docId);
    expect(ctx.sourcePath).toBe('folder/Note.md');
    expect(ctx.frontmatter).toEqual({ kind: 'probe' });
    expect(ctx.containerEl).toBe(h.view.sizerEl);
    expect(ctx.el).toBe(early.el);
    // Detached while processed; the wrapper class is already there for the earliest processor.
    expect(seen.every((entry) => !entry.connected)).toBe(true);
    expect(seen[2]!.cls).toBe('el-h1');
    // All processors of one view share the document id.
    expect(new Set(seen.map((entry) => entry.ctx.docId)).size).toBe(1);
  });

  it('getSectionInfo answers for a wrapper and its descendants, fences included', async () => {
    const h = tracked(harness());
    const text = 'Intro.\n\n```hakprobe\nline one\nline two\n```\n\nOutro.';
    const infos: unknown[] = [];
    register(
      MarkdownPreviewRenderer.createCodeBlockPostProcessor('hakprobe', (_source, el, ctx) => {
        infos.push(ctx.getSectionInfo(el));
        infos.push(el.parentElement!.className);
      }),
    );
    await h.set(text);
    expect(infos).toEqual([{ text, lineStart: 2, lineEnd: 5 }, 'el-pre']);
    const outside = document.body.createDiv();
    expect(h.view.getSectionInfo(outside)).toBeNull();
    expect(h.view.getSectionInfo(h.view.sizerEl)).toBeNull();
  });

  it('loads a render child at once, even though the owner never loaded the view', async () => {
    const h = tracked(harness());
    const events: string[] = [];
    register((el, ctx) => {
      const child = new MarkdownRenderChild(el);
      child.onload = () => events.push(`load:${el.textContent}:${el.isConnected}`);
      child.onunload = () => events.push(`unload:${el.textContent}`);
      ctx.addChild(child);
      events.push(`added:${el.textContent}`);
    });
    await h.set('One.\n\nTwo.');
    // `onload` ran inside `addChild`, on a detached section.
    expect(events).toEqual(['load:One.:false', 'added:One.', 'load:Two.:false', 'added:Two.']);

    events.length = 0;
    await h.set('One.\n\nTwo, edited.');
    // The new child loads first; the child of the replaced section unloads when the pass is done.
    expect(events).toEqual(['load:Two, edited.:false', 'added:Two, edited.', 'unload:Two.']);

    events.length = 0;
    h.view.clear();
    expect(events.sort()).toEqual(['unload:One.', 'unload:Two, edited.']);
  });

  it('keeps a child whose element sits in an untouched section', async () => {
    const h = tracked(harness());
    let unloads = 0;
    register((el, ctx) => {
      const child = new MarkdownRenderChild(el.createDiv());
      child.onunload = () => unloads++;
      ctx.addChild(child);
    });
    await h.set('Keep.\n\nChange.');
    await h.set('Keep.\n\nChanged.');
    // Only the child of the replaced section went; the one in the untouched section stayed loaded.
    expect(unloads).toBe(1);
    h.view.unload();
    expect(unloads).toBe(3);
  });

  it('ctx.replace rewrites the section source and tells the owner', async () => {
    const h = tracked(harness());
    let replace: ((text: string) => void) | null = null;
    register((el, ctx) => {
      if (el.textContent === 'Middle.') replace = (text) => (ctx as unknown as { replace(text: string): void }).replace(text);
    });
    await h.set('Top.\n\nMiddle.\n\nBottom.');
    replace!('Replaced.');
    await h.view.whenRendered();
    expect(h.owner.changes).toEqual(['Top.\n\nReplaced.\n\nBottom.']);
    expect(h.wrappers().map((el) => el.textContent)).toEqual(['Top.', 'Replaced.', 'Bottom.']);
  });

  it('ctx.replaceCode rewrites the content of the block it was called for', async () => {
    const h = tracked(harness());
    const rewrite: Array<(text: string) => void> = [];
    register(
      MarkdownPreviewRenderer.createCodeBlockPostProcessor('hakprobe', (_source, _el, ctx) => {
        const replaceCode = (ctx as unknown as { replaceCode(text: string): void }).replaceCode;
        rewrite.push((text) => replaceCode(text));
      }),
    );
    await h.set('Before.\n\n```hakprobe\nold one\nold two\n```\n\n> ```hakprobe\n> quoted\n> ```\n');
    rewrite[0]!('new');
    await h.view.whenRendered();
    expect(h.owner.changes[0]).toBe('Before.\n\n```hakprobe\nnew\n```\n\n> ```hakprobe\n> quoted\n> ```\n');
  });
});

describe('what a processor sees, by sort order (reading view)', () => {
  beforeAll(async () => {
    await loadPrismLanguage('js');
  });

  it('matches the observed table', async () => {
    const h = tracked(harness('30-postprocess.md'));
    const seen: Record<string, Record<string, Record<string, boolean>>> = { early: {}, default: {}, late: {} };
    const probe = (name: string) => (el: HTMLElement) => {
      const state: Record<string, boolean> = { connected: el.isConnected, wrapperClass: /(^| )el-/.test(el.className) };
      const heading = el.querySelector('h1');
      if (heading) Object.assign(state, { indicator: heading.querySelector('.heading-collapse-indicator') !== null, dir: heading.hasAttribute('dir') });
      const item = el.querySelector('li');
      if (item) Object.assign(state, { bullet: item.querySelector('.list-bullet') !== null, unresolved: el.querySelector('a.is-unresolved') !== null });
      const front = el.querySelector('pre.frontmatter') as HTMLElement | null;
      if (front) Object.assign(state, { hidden: front.style.display === 'none', frontClass: el.classList.contains('mod-frontmatter') });
      const code = el.querySelector('code.language-js');
      if (code) Object.assign(state, { copy: el.querySelector('.copy-code-button') !== null, tokens: code.querySelector('.token') !== null });
      const callout = el.querySelector('.callout');
      if (callout) Object.assign(state, { icon: callout.querySelector('.callout-icon svg') !== null, embed: el.querySelector('.internal-embed.is-loaded') !== null });
      const key = front ? 'frontmatter' : code ? 'code' : el.className.split(' ')[0] || 'empty';
      seen[name]![key] = state;
    };
    register(probe('early'), -100);
    register(probe('default'));
    register(probe('late'), 100);
    await h.set(fs.readFileSync(path.join(sources, '30-postprocess.md'), 'utf8'));

    expect(seen.early!['el-h1']).toEqual({ connected: false, wrapperClass: true, indicator: true, dir: false });
    expect(seen.default!['el-h1']).toEqual({ connected: false, wrapperClass: true, indicator: true, dir: true });
    expect(seen.early!['el-ul']).toEqual({ connected: false, wrapperClass: true, bullet: true, unresolved: false });
    expect(seen.late!['el-ul']).toEqual({ connected: false, wrapperClass: true, bullet: true, unresolved: false });
    expect(seen.early!.frontmatter).toMatchObject({ hidden: false, frontClass: false });
    expect(seen.default!.frontmatter).toMatchObject({ hidden: true, frontClass: true });
    expect(seen.early!.code).toMatchObject({ copy: false, tokens: false });
    expect(seen.default!.code).toMatchObject({ copy: true, tokens: false });
    expect(seen.late!.code).toMatchObject({ copy: true, tokens: true });
    expect(seen.early!['el-div']).toMatchObject({ icon: false, embed: false });
    expect(seen.default!['el-div']).toMatchObject({ icon: true, embed: false });
    expect(seen.late!['el-div']).toMatchObject({ icon: true, embed: false });

    // Afterwards: embeds are loaded and unresolved links are marked.
    expect(h.view.sizerEl.querySelector('.internal-embed.image-embed.is-loaded img')).not.toBeNull();
    expect(h.view.sizerEl.querySelector('a.internal-link.is-unresolved')!.textContent).toBe('No Such Note');
  });
});

describe('unresolved links', () => {
  it('marks only links whose file is missing and follows the vault', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = tracked(harness());
    h.fake.setFile('Note.md', '[[Target Note]] [[Target Note#Nope]] [[#Local]] [[No Such Note]]');
    h.view.set('[[Target Note]] [[Target Note#Nope]] [[#Local]] [[No Such Note]]', false);
    await vi.runAllTimersAsync();
    const unresolved = (): string[] => Array.from(h.view.sizerEl.querySelectorAll('a.is-unresolved')).map((a) => a.textContent ?? '');
    expect(unresolved()).toEqual(['No Such Note']);

    h.fake.setFile('No Such Note.md', 'now it exists');
    h.fake.vault.trigger('create', h.fake.file('No Such Note.md'));
    expect(unresolved()).toEqual(['No Such Note']);
    await vi.advanceTimersByTimeAsync(600);
    expect(unresolved()).toEqual([]);
  });
});

describe('find in the reading view', () => {
  it('keeps its count true when the note is rendered again while the bar is open', async () => {
    const h = tracked(harness());
    await h.set('alpha beta alpha\n\ngamma alpha');
    h.view.showSearch();
    const input = h.view.containerEl.querySelector('.document-search-input input') as HTMLInputElement;
    const count = (): string => h.view.containerEl.querySelector('.document-search-count')?.textContent ?? '';
    input.value = 'alpha';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(count()).toBe('1 of 3');
    // The same note, changed elsewhere: the view is given the new text without being cleared.
    await h.set('alpha only once now');
    await Promise.resolve();
    expect(count()).toBe('1 of 1');
    expect(h.view.containerEl.querySelector('.document-search-container')).not.toBeNull();
  });
});

describe('interaction', () => {
  it('ticking a task edits the source through the owner', async () => {
    const h = tracked(harness());
    await h.set('Intro.\n\n- [ ] open\n- [x] done\n  - [/] nested');
    const boxes = (): HTMLInputElement[] => Array.from(h.view.sizerEl.querySelectorAll('input.task-list-item-checkbox'));
    boxes()[0]!.click();
    await h.view.whenRendered();
    expect(h.owner.changes[0]).toBe('Intro.\n\n- [x] open\n- [x] done\n  - [/] nested');
    boxes()[2]!.click();
    await h.view.whenRendered();
    expect(h.owner.changes[1]).toBe('Intro.\n\n- [x] open\n- [x] done\n  - [ ] nested');
    expect(h.view.sizerEl.querySelectorAll('li.is-checked')).toHaveLength(2);
  });

  it('folds a heading: the wrapper and indicator are marked and the sections below are detached', async () => {
    const h = tracked(harness());
    await h.set(fs.readFileSync(path.join(sources, '31-embeds-fold.md'), 'utf8').split('\n').slice(8).join('\n'));
    const text = (): string[] => h.wrappers().map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim());
    expect(text()).toEqual(['Fold me', 'Hidden when folded.', 'Child heading', 'Child text.', 'Sibling', 'parent item child item']);
    const indicator = h.wrappers()[0]!.querySelector('.heading-collapse-indicator') as HTMLElement;
    expect(indicator.parentElement!.firstChild).toBe(indicator);
    indicator.click();
    expect(text()).toEqual(['Fold me', 'Sibling', 'parent item child item']);
    expect(h.wrappers()[0]!.className).toBe('el-h1 is-collapsed');
    expect(indicator.classList.contains('is-collapsed')).toBe(true);
    expect(indicator.getAttribute('aria-expanded')).toBe('false');
    // Lines are counted as an editor counts them: the text ends with a line break, so 13.
    expect(h.view.getFoldInfo()).toEqual({ folds: [{ from: 0, to: 6 }], lines: 13 });

    // Keyboard: Enter on the focused indicator unfolds.
    indicator.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(text()).toHaveLength(6);
    expect(h.view.getFoldInfo()).toBeNull();
  });

  it('folds a list item and reports it', async () => {
    const h = tracked(harness());
    await h.set('- parent item\n  - child item\n- other');
    const indicator = h.view.sizerEl.querySelector('.list-collapse-indicator') as HTMLElement;
    indicator.click();
    const item = indicator.closest('li')!;
    expect(item.classList.contains('is-collapsed')).toBe(true);
    expect(indicator.classList.contains('is-collapsed')).toBe(true);
    expect(h.view.getFoldInfo()).toEqual({ folds: [{ from: 0, to: 1 }], lines: 3 });
  });

  it('applies fold info, also before the sections are rendered', async () => {
    const h = tracked(harness());
    h.view.set('# A\n\ntext a\n\n# B\n\n- p\n  - c', false);
    h.view.applyFoldInfo({ folds: [{ from: 0, to: 2 }, { from: 6, to: 7 }], lines: 8 });
    await h.view.whenRendered();
    expect(h.wrappers().map((el) => Array.from(el.classList).sort().join(' '))).toEqual(['el-h1 is-collapsed', 'el-h1', 'el-ul']);
    expect(h.view.sizerEl.querySelector('li.is-collapsed')).not.toBeNull();
    expect(h.view.getFoldInfo()).toEqual({ folds: [{ from: 0, to: 2 }, { from: 6, to: 7 }], lines: 8 });
  });

  it('opens internal links through the workspace, with the modifier deciding the pane', async () => {
    const h = tracked(harness('folder/Note.md'));
    await h.set('[[Target Note#Second Section|alias]] and #tag and [site](https://example.com)');
    const link = h.view.sizerEl.querySelector('a.internal-link') as HTMLElement;
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true, metaKey: true }));
    link.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    expect(h.fake.opened).toEqual([
      { linktext: 'Target Note#Second Section', sourcePath: 'folder/Note.md', newLeaf: false },
      { linktext: 'Target Note#Second Section', sourcePath: 'folder/Note.md', newLeaf: 'tab' },
      { linktext: 'Target Note#Second Section', sourcePath: 'folder/Note.md', newLeaf: 'tab' },
    ]);

    const tag = h.view.sizerEl.querySelector('a.tag') as HTMLElement;
    const tagClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    tag.dispatchEvent(tagClick);
    expect(tagClick.defaultPrevented).toBe(true);
    expect(h.fake.searches).toEqual(['tag:#tag']);

    const external = h.view.sizerEl.querySelector('a.external-link') as HTMLAnchorElement;
    const externalClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    external.addEventListener('click', (event) => event.preventDefault(), { once: true });
    external.dispatchEvent(externalClick);
    expect(external.target).toBe('_blank');
    expect(external.rel.split(' ')).toContain('noopener');
    expect(h.fake.opened).toHaveLength(3);
  });

  it('triggers hover-link once per entry into an internal link', async () => {
    const h = tracked(harness());
    await h.set('See [[Target Note|the **target**]].');
    const events: any[] = [];
    h.fake.workspace.on('hover-link', (info: unknown) => events.push(info));
    const link = h.view.sizerEl.querySelector('a.internal-link') as HTMLElement;
    link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: link }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ source: 'preview', hoverParent: h.owner, targetEl: link, linktext: 'Target Note', sourcePath: 'Note.md' });
    expect(events[0].event).toBeInstanceOf(MouseEvent);
  });

  it('reports and applies scroll as ephemeral state', () => {
    const { view } = tracked(harness());
    view.setEphemeralState({ scroll: 12.5 });
    expect(view.getScroll()).toBe(12.5);
    expect(view.getEphemeralState({ other: 1 })).toEqual({ other: 1, scroll: 12.5 });
  });
});

describe('embeds in a reading view', () => {
  it('goes through app.embedRegistry for notes when a creator is registered', async () => {
    const h = tracked(harness());
    const calls: Array<{ context: I.EmbedContext; file: O.TFile | null; subpath: string }> = [];
    const registry = (h.fake.app as unknown as { embedRegistry: EmbedRegistry }).embedRegistry;
    let loads = 0;
    registry.registerExtension('md', (context, file, subpath) => {
      calls.push({ context, file, subpath });
      const component = new Component();
      component.onload = () => {
        loads++;
        context.containerEl.createDiv({ cls: 'markdown-embed-content', text: 'editor embed' });
      };
      return component as never;
    });
    await h.set('![[Target Note#Second Section]]');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.file).toBe(h.fake.file('Target Note.md'));
    expect(calls[0]!.subpath).toBe('#Second Section');
    expect(calls[0]!.context.app).toBe(h.fake.app);
    expect(calls[0]!.context.containerEl.classList.contains('is-loaded')).toBe(true);
    expect(calls[0]!.context.sourcePath).toBe('Note.md');
    expect(calls[0]!.context.depth).toBe(1);
    expect(calls[0]!.context.displayMode).toBe(false);
    expect(loads).toBe(1);
  });

  it('falls back to its own display-only note embed without one', async () => {
    const h = tracked(harness());
    await h.set('![[Target Note#Second Section]]\n\n![[Target Note#^para1]]');
    const [heading, block] = Array.from(h.view.sizerEl.querySelectorAll<HTMLElement>('.internal-embed'));
    expect(heading!.className).toBe('internal-embed is-loaded markdown-embed inline-embed');
    expect(heading!.getAttribute('data-type')).toBe('heading');
    expect(Array.from(heading!.querySelectorAll('h2, h3, p')).map((el) => el.textContent)).toEqual([
      'Second Section',
      'Text under the second section.',
      'Deeper',
      'Deep text.',
    ]);
    expect(block!.getAttribute('data-type')).toBe('block');
    expect(block!.querySelector('.markdown-preview-view p')!.textContent).toBe('Opening paragraph of the target. ');
    expect(heading!.querySelector('.markdown-embed-link')!.getAttribute('aria-label')).toBe('Open link');
  });

  it('stops a note that embeds itself and limits the depth of a chain', async () => {
    const files: Record<string, string> = { 'Self.md': 'Self text.\n\n![[Self]]' };
    for (let level = 1; level <= 8; level++) files[`L${level}.md`] = `Level ${level}.\n\n![[L${level + 1}]]`;
    files['L9.md'] = 'Level 9.';
    const h = tracked(harness('Note.md', files));
    await h.set('![[Self]]\n\n![[L1]]');
    const [self, chain] = Array.from(h.view.sizerEl.querySelectorAll<HTMLElement>(':scope > .el-p > p > .internal-embed'));
    // The note itself once, then a card where it would repeat.
    expect(self!.querySelectorAll('.markdown-embed')).toHaveLength(0);
    expect(self!.querySelectorAll('.file-embed.mod-generic')).toHaveLength(1);
    expect(self!.textContent).toContain('Self text.');
    // Five levels of notes, the sixth is a card.
    expect(chain!.textContent).toContain('Level 5.');
    expect(chain!.textContent).not.toContain('Level 6.');
    expect(chain!.querySelectorAll('.file-embed.mod-generic')).toHaveLength(1);
    expect(chain!.querySelector('.file-embed.mod-generic')!.textContent).toBe(' L6.md');
  });

  it('keeps the clicks of a reading view nested in an embed to that view', async () => {
    const h = tracked(harness('Note.md', { 'Inner.md': '# Inner heading\n\nInner text.\n\n- [ ] inner task' }));
    const registry = (h.fake.app as unknown as { embedRegistry: EmbedRegistry }).embedRegistry;
    const inner: MarkdownPreviewView[] = [];
    const innerChanges: string[] = [];
    // What the editor's embed does outside display mode: a reading view of its own inside the host.
    registry.registerExtension('md', (context, file) => {
      const component = new Component() as Component & { containerEl: HTMLElement };
      component.containerEl = context.containerEl;
      component.onload = () => {
        const nested = new MarkdownPreviewView({
          app: context.app,
          file,
          contentEl: context.containerEl.createDiv({ cls: 'markdown-embed-content' }),
          hoverPopover: null,
          onPreviewDataChange: (data) => void innerChanges.push(data),
        });
        inner.push(nested);
        nested.set(h.fake.files.get(file!.path) ?? '', true);
        component.register(() => nested.unload());
      };
      return component as never;
    });
    await h.set('# Outer heading\n\n![[Inner]]\n\nOuter text.');
    await inner[0]!.whenRendered();

    const indicator = inner[0]!.sizerEl.querySelector('.heading-collapse-indicator') as HTMLElement;
    indicator.click();
    expect(inner[0]!.getFoldInfo()).toEqual({ folds: [{ from: 0, to: 4 }], lines: 5 });
    // The outer view did not take the click for one of its own sections.
    expect(h.view.getFoldInfo()).toBeNull();
    expect(h.wrappers().map((el) => el.classList.contains('is-collapsed'))).toEqual([false, false, false]);

    (inner[0]!.sizerEl.querySelector('.heading-collapse-indicator') as HTMLElement).click();
    await inner[0]!.whenRendered();
    (inner[0]!.sizerEl.querySelector('input.task-list-item-checkbox') as HTMLElement).click();
    expect(innerChanges).toEqual(['# Inner heading\n\nInner text.\n\n- [x] inner task']);
    expect(h.owner.changes).toEqual([]);
  });

  it('stops a cycle when the registered creator renders into a detached element and attaches it later', async () => {
    const h = tracked(harness('Note.md', { 'A.md': 'In A.\n\n![[B]]', 'B.md': 'In B.\n\n![[A]]' }));
    const registry = (h.fake.app as unknown as { embedRegistry: EmbedRegistry }).embedRegistry;
    const { MarkdownRenderer } = await import('./renderer');
    let created = 0;
    // The nesting cannot be read off the DOM here: the target is not under the host while rendering.
    registry.registerExtension('md', (context, file) => {
      created++;
      const component = new Component() as Component & { containerEl: HTMLElement };
      component.containerEl = context.containerEl;
      component.onload = (async () => {
        const detached = createDiv({ cls: 'markdown-preview-view markdown-rendered' });
        await MarkdownRenderer.render(context.app, h.fake.files.get(file!.path) ?? '', detached, file!.path, component);
        context.containerEl.appendChild(detached);
      }) as never;
      return component as never;
    });
    await h.set('![[A]]');
    // A, then B inside it, then a card where A would come round again.
    expect(created).toBe(2);
    const text = h.view.sizerEl.textContent ?? '';
    expect(text).toContain('In A.');
    expect(text).toContain('In B.');
    expect(h.view.sizerEl.querySelectorAll('.file-embed.mod-generic')).toHaveLength(1);
    expect(h.view.sizerEl.querySelector('.internal-embed')!.classList.contains('markdown-embed')).toBe(true);
  });

  it('bounds a chain whose nesting cannot be traced at all', async () => {
    const h = tracked(harness('Note.md', { 'A.md': 'In A.\n\n![[B#Part]]', 'B.md': '# Part\n\n![[A#Top]]' }));
    const registry = (h.fake.app as unknown as { embedRegistry: EmbedRegistry }).embedRegistry;
    const { MarkdownRenderer } = await import('./renderer');
    let created = 0;
    // Worst case: a detached target and a component the loader has never seen, embedding by
    // subpath so that no note is recognised as embedding itself.
    registry.registerExtension('md', (context, file) => {
      created++;
      const component = new Component();
      component.onload = (async () => {
        const detached = createDiv();
        await MarkdownRenderer.render(context.app, h.fake.files.get(file!.path) ?? '', detached, file!.path, new Component());
        context.containerEl.appendChild(detached);
      }) as never;
      return component as never;
    });
    await h.set('![[A#Top]]');
    expect(created).toBeGreaterThan(5);
    expect(created).toBeLessThanOrEqual(128);
    expect(h.view.sizerEl.querySelectorAll('.file-embed.mod-generic').length).toBeGreaterThan(0);
  });

  it('unloads an embed whose section went away', async () => {
    const h = tracked(harness());
    const registry = (h.fake.app as unknown as { embedRegistry: EmbedRegistry }).embedRegistry;
    let unloads = 0;
    registry.unregisterExtension('png');
    registry.registerExtension('png', (context) => {
      const component = new Component() as Component & { containerEl: HTMLElement };
      component.containerEl = context.containerEl;
      component.onunload = () => unloads++;
      return component as never;
    });
    await h.set('![[pixel.png]]\n\nText.');
    await h.set('Text.');
    expect(unloads).toBe(1);
  });
});

describe('reading view output matches the captures', () => {
  const names = fs
    .readdirSync(fixtures)
    .filter((file) => file.endsWith('.view.html'))
    .map((file) => file.replace('.view.html', ''));

  const DROP: Record<string, string[]> = {
    // The dangling `==` quirk of markdown.md §9 is not reproduced by the parser.
    '08-inline-formatting': ['.el-p:nth-child(3)'],
    // A note embedding itself: the reference nests copies down to the depth limit, we show a card.
    '31-embeds-fold': ['.el-p:has(> p > [src="31-embeds-fold"])'],
    // The embedded search of a `query` block is the search plugin's and not built yet.
    '12-math-code': ['.el-pre:has(.internal-query)', '.el-pre:has(code.language-query)'],
  };

  // Attributes we add for keyboard and screen-reader users, which the captures do not have.
  const OWN_ATTRIBUTES: Array<[string, string[]]> = [
    ['button.copy-code-button', ['type', 'aria-label']],
    ['.callout-title', ['role', 'tabindex', 'aria-expanded']],
    ['.internal-embed', ['role', 'tabindex', 'aria-label', 'data-type']],
    ['.collapse-indicator', ['role', 'tabindex', 'aria-label', 'aria-expanded']],
    ['.pdf-embed', ['style']],
    // Measured sizes.
    ['.markdown-preview-sizer, .markdown-preview-pusher', ['style']],
  ];

  it('finds the fixtures', () => {
    expect(names.length).toBeGreaterThanOrEqual(20);
  });

  for (const name of names) {
    it(name, async () => {
      const source = fs.readFileSync(path.join(sources, `${name}.md`), 'utf8');
      const h = tracked(harness(`${name}.md`));
      await h.set(source);
      const options = {
        drop: [
          ...(DROP[name] ?? []),
          // The owner's: inline title, properties editor, in-document backlinks.
          '.mod-header > *',
          '.mod-footer > *',
        ],
        // Diagrams and the PDF viewer are drawn by their libraries; an embedded note is the embed
        // creator's (the editor's in the app), so only its host element is compared.
        hollow: ['.mermaid', '.pdf-embed', '.markdown-embed'],
        ignoreAttributes: ['playsinline', 'overflow'],
        ignoreAttributesOn: OWN_ATTRIBUTES,
        ignoreClasses: ['node-insert-event'],
        docId: h.view.docId,
      };
      const want = parseCapture(fs.readFileSync(path.join(fixtures, `${name}.view.html`), 'utf8'));
      expect(normalizeDom(h.view.previewEl, options)).toBe(normalizeDom(want, options));
    });
  }
});
