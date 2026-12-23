// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as O from 'obsidian';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Component } from '../base/component';
import { loadPrismLanguage } from '../base/loaders';
import type { EmbedRegistry } from './embed-registry';
import { builtinPostProcessors } from './post-processors';
import { MarkdownPreviewRenderer, MarkdownRenderer } from './renderer';
import { MarkdownRenderChild } from './render-child';
import { createFakeApp, normalizeDom, parseCapture, type FakeApp } from './testing';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, '__fixtures__');
const sources = path.resolve(here, '../../../../shared/markdown/__fixtures__');

// Our own stand-ins for the notes and files the captured vault held next to the fixture notes.
export const SUPPORT_FILES: Record<string, string> = {
  'Target Note.md': [
    '---',
    'aliases:',
    '  - TN',
    '---',
    '# Target Note',
    '',
    'Opening paragraph of the target. ^para1',
    '',
    '## Second Section',
    '',
    'Text under the second section.',
    '',
    '### Deeper',
    '',
    'Deep text.',
    '',
    '## Third Section',
    '',
    'Closing text.',
    '',
  ].join('\n'),
  'folder/Deep Note.md': 'Deep note.\n',
  'pixel.png': '',
  'doc.pdf': '',
  'clip.wav': '',
  'movie.mp4': '',
  'data.csv': 'a,b\n',
  'board.canvas': '{}',
};

function container(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'markdown-rendered hk-standalone';
  document.body.appendChild(el);
  return el;
}

function fakeApp(extra: Record<string, string> = {}): FakeApp {
  const fake = createFakeApp({ ...SUPPORT_FILES, ...extra });
  // The PDF viewer needs a worker and a canvas; here only its host element matters.
  const registry = (fake.app as unknown as { embedRegistry: EmbedRegistry }).embedRegistry;
  registry.unregisterExtension('pdf');
  registry.registerExtension('pdf', (context) => {
    context.containerEl.addClass('pdf-embed');
    return new Component() as never;
  });
  return fake;
}

beforeAll(() => {
  // jsdom never loads an image, so "wait for the image" would only ever end by its time limit.
  Object.defineProperty(HTMLImageElement.prototype, 'complete', { configurable: true, get: () => true });
});

const registered: O.MarkdownPostProcessor[] = [];
function register(processor: O.MarkdownPostProcessor, sortOrder?: number): O.MarkdownPostProcessor {
  MarkdownPreviewRenderer.registerPostProcessor(processor, sortOrder);
  registered.push(processor);
  return processor;
}

afterEach(() => {
  for (const processor of registered.splice(0)) MarkdownPreviewRenderer.unregisterPostProcessor(processor);
  for (const language of Object.keys(MarkdownPreviewRenderer.codeBlockPostProcessors)) {
    MarkdownPreviewRenderer.unregisterCodeBlockPostProcessor(language);
  }
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('post-processor registry', () => {
  it('holds eleven built-ins without a sort order and the highlighter at 100', () => {
    const list = MarkdownPreviewRenderer.postProcessors;
    expect(list.slice(0, 12)).toEqual(builtinPostProcessors());
    expect(list.slice(0, 11).every((processor) => !('sortOrder' in processor))).toBe(true);
    expect(list[11]!.sortOrder).toBe(100);
  });

  it('keeps the list stably sorted by sortOrder, missing counting as 0', () => {
    const before = register(() => {}, -5);
    const plain = register(() => {});
    const zero = register(() => {}, 0);
    const late = register(() => {}, 100);
    const list = MarkdownPreviewRenderer.postProcessors;
    expect(list[0]).toBe(before);
    expect(list.slice(12, 14)).toEqual([plain, zero]);
    // Registered after the built-in at 100, so it runs after highlighting.
    expect(list.slice(14)).toEqual([builtinPostProcessors()[11], late]);
    expect('sortOrder' in plain).toBe(true);
    expect(plain.sortOrder).toBeUndefined();
  });

  it('unregisters by identity', () => {
    const processor = register(() => {});
    MarkdownPreviewRenderer.unregisterPostProcessor(processor);
    expect(MarkdownPreviewRenderer.postProcessors).not.toContain(processor);
    expect(MarkdownPreviewRenderer.postProcessors).toHaveLength(12);
  });

  it('throws on a second code-block processor for a language', () => {
    MarkdownPreviewRenderer.registerCodeBlockPostProcessor('probe', () => {});
    expect(() => MarkdownPreviewRenderer.registerCodeBlockPostProcessor('probe', () => {})).toThrow(
      'Code block postprocessor for language probe is already registered',
    );
    MarkdownPreviewRenderer.unregisterCodeBlockPostProcessor('probe');
    expect(() => MarkdownPreviewRenderer.registerCodeBlockPostProcessor('probe', () => {})).not.toThrow();
  });
});

describe('MarkdownRenderer.render', () => {
  it('appends and post-processes before it returns', () => {
    const el = container();
    el.createDiv({ cls: 'already-there' });
    const calls: Array<{ el: HTMLElement; ctx: O.MarkdownPostProcessorContext; children: number }> = [];
    register((target, ctx) => {
      calls.push({ el: target, ctx, children: target.children.length });
    });
    const { app } = fakeApp();
    const promise = MarkdownRenderer.render(app, '# Title\n\nText with [[Target Note]].\n\n- [x] done', el, 'Note.md', new Component());

    // Not awaited: everything below must already hold.
    expect(promise).toBeInstanceOf(Promise);
    expect(Array.from(el.children).map((child) => child.nodeName)).toEqual(['DIV', 'H1', 'P', 'UL']);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.el).toBe(el);
    expect(calls[0]!.children).toBe(4);
    // Built-ins of sort order 0 ran before the plugin processor.
    expect(el.querySelector('h1')!.getAttribute('dir')).toBe('auto');
    return promise;
  });

  it('emits bare blocks: no wrappers, indicators, bullets or data-line', async () => {
    const el = container();
    await MarkdownRenderer.render(fakeApp().app, '# H\n\n- a\n  - b\n- [ ] t\n\n```js\nx\n```', el, 'Note.md', new Component());
    expect(el.querySelector('[class^="el-"]')).toBeNull();
    expect(el.querySelector('.collapse-indicator, .list-bullet, .has-list-bullet, [data-line]')).toBeNull();
    expect(el.querySelector('input.task-list-item-checkbox')).not.toBeNull();
    expect(el.querySelector('a.is-unresolved')).toBeNull();
  });

  it('passes a plain context with the observed keys', async () => {
    const el = container();
    let seen: Record<string, unknown> | null = null;
    register((_target, ctx) => {
      seen = ctx as unknown as Record<string, unknown>;
    });
    const component = new Component();
    await MarkdownRenderer.render(fakeApp().app, '---\nkind: probe\n---\n\nText', el, 'folder/Note.md', component);
    const ctx = seen as unknown as Record<string, any>;
    expect(Object.getPrototypeOf(ctx)).toBe(Object.prototype);
    expect(Object.keys(ctx).sort()).toEqual(
      ['addChild', 'containerEl', 'displayMode', 'docId', 'el', 'frontmatter', 'getSectionInfo', 'promises', 'replace', 'sourcePath'].sort(),
    );
    expect(ctx.docId).toMatch(/^[0-9a-f]{16}$/);
    expect(ctx.sourcePath).toBe('folder/Note.md');
    expect(ctx.frontmatter).toEqual({ kind: 'probe' });
    expect(ctx.el).toBe(el);
    expect(ctx.containerEl).toBe(el);
    expect(ctx.displayMode).toBe(true);
    expect(ctx.getSectionInfo(el.querySelector('p'))).toBeNull();
    expect(() => ctx.replace('x')).not.toThrow();
    // Frontmatter is emitted hidden, and its marker classes land on the caller's element.
    expect(el.classList.contains('mod-frontmatter')).toBe(true);
    expect((el.querySelector('pre.frontmatter') as HTMLElement).style.display).toBe('none');
  });

  it('uses a fresh document id per call', async () => {
    const ids: string[] = [];
    register((_target, ctx) => {
      ids.push(ctx.docId);
    });
    const { app } = fakeApp();
    await MarkdownRenderer.render(app, 'a', container(), 'a.md', new Component());
    await MarkdownRenderer.render(app, 'b', container(), 'a.md', new Component());
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('adds render children to the caller component and loads them when it is loaded', async () => {
    const component = new Component();
    component.load();
    let loaded = 0;
    register((target, ctx) => {
      const child = new MarkdownRenderChild(target);
      child.onload = () => {
        loaded++;
      };
      ctx.addChild(child);
    });
    await MarkdownRenderer.render(fakeApp().app, 'text', container(), 'a.md', component);
    expect(loaded).toBe(1);
    expect(component._children).toHaveLength(1);
  });

  it('waits for processor promises, including late ones', async () => {
    const order: string[] = [];
    register((_target, ctx) => {
      const internal = ctx as unknown as { promises: Array<Promise<unknown>> };
      return new Promise<void>((resolve) => {
        setTimeout(() => {
          order.push('first');
          internal.promises.push(
            new Promise<void>((later) => {
              setTimeout(() => {
                order.push('late');
                later();
              }, 5);
            }),
          );
          resolve();
        }, 5);
      });
    });
    await MarkdownRenderer.render(fakeApp().app, 'text', container(), 'a.md', new Component());
    expect(order).toEqual(['first', 'late']);
  });

  it('keeps going when a processor throws or rejects', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let after = 0;
    register(() => {
      throw new Error('broken processor');
    });
    register(() => Promise.reject(new Error('rejected')));
    register(() => {
      after++;
    });
    const el = container();
    await expect(MarkdownRenderer.render(fakeApp().app, 'text', el, 'a.md', new Component())).resolves.toBeUndefined();
    expect(after).toBe(1);
    expect(el.querySelector('p')!.textContent).toBe('text');
    expect(errors).toHaveBeenCalled();
  });

  it('renders without a component, with one console error, and without embeds', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app } = fakeApp();
    const el = container();
    await MarkdownRenderer.render(app, '![[pixel.png]]', el, 'a.md', undefined as unknown as O.Component);
    await MarkdownRenderer.render(app, 'again', el, 'a.md', undefined as unknown as O.Component);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(el.querySelector('.internal-embed')!.classList.contains('is-loaded')).toBe(false);
  });

  it('renderMarkdown is render without an app: no embeds', async () => {
    const el = container();
    await MarkdownRenderer.renderMarkdown('Text ![[pixel.png]] and **bold**', el, 'a.md', new Component());
    expect(el.querySelector('strong')!.textContent).toBe('bold');
    expect(el.querySelector('.internal-embed.is-loaded')).toBeNull();
  });

  it('honours strictLineBreaks', async () => {
    const fake = fakeApp();
    const loose = container();
    await MarkdownRenderer.render(fake.app, 'one\ntwo', loose, 'a.md', new Component());
    expect(loose.querySelectorAll('br')).toHaveLength(1);
    fake.config.strictLineBreaks = true;
    const strict = container();
    await MarkdownRenderer.render(fake.app, 'one\ntwo', strict, 'a.md', new Component());
    expect(strict.querySelectorAll('br')).toHaveLength(0);
  });
});

describe('code block processors', () => {
  it('replaces the pre, strips one trailing newline, and shares the context', async () => {
    const calls: Array<{ source: string; el: HTMLElement; parent: Element | null; ctx: unknown }> = [];
    let outer: unknown = null;
    register((_target, ctx) => {
      outer = ctx;
    }, -1);
    const processor = MarkdownPreviewRenderer.createCodeBlockPostProcessor('hakprobe', (source, el, ctx) => {
      calls.push({ source, el, parent: el.parentElement, ctx });
      el.setText('rendered');
    });
    register(processor);
    const el = container();
    await MarkdownRenderer.render(
      fakeApp().app,
      '```hakprobe\nline one\nline two\n```\n\n```hakprobe\n\n```\n\n```other\nx\n```',
      el,
      'a.md',
      new Component(),
    );
    expect(calls.map((call) => call.source)).toEqual(['line one\nline two', '']);
    expect(calls[0]!.el.className).toBe('block-language-hakprobe');
    expect(calls[0]!.parent).toBe(el);
    expect(calls[0]!.ctx).toBe(outer);
    expect(typeof (outer as { replaceCode?: unknown }).replaceCode).toBe('function');
    expect(el.querySelectorAll('pre')).toHaveLength(1);
    expect(el.querySelector('.block-language-hakprobe')!.textContent).toBe('rendered');
    // The copy button of the replaced pre went with it.
    expect(el.querySelector('.block-language-hakprobe button')).toBeNull();
  });

  it('pushes a truthy handler result to ctx.promises and waits for it', async () => {
    let finished = false;
    register(
      MarkdownPreviewRenderer.createCodeBlockPostProcessor('slow', async (_source, el) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        el.setText('done');
        finished = true;
      }),
    );
    const el = container();
    await MarkdownRenderer.render(fakeApp().app, '```slow\nx\n```', el, 'a.md', new Component());
    expect(finished).toBe(true);
  });

  it('survives a handler that throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let second = false;
    register(
      MarkdownPreviewRenderer.createCodeBlockPostProcessor('boom', (source) => {
        if (source === 'first') throw new Error('handler failed');
        second = true;
      }),
    );
    await MarkdownRenderer.render(fakeApp().app, '```boom\nfirst\n```\n\n```boom\nsecond\n```', container(), 'a.md', new Component());
    expect(second).toBe(true);
  });

  it('leaves a later highlighter nothing to do for a replaced block', async () => {
    register(MarkdownPreviewRenderer.createCodeBlockPostProcessor('js', (_source, el) => void el.setText('mine')));
    const el = container();
    await MarkdownRenderer.render(fakeApp().app, '```js\nlet a = 1;\n```', el, 'a.md', new Component());
    expect(el.querySelector('.token')).toBeNull();
    expect(el.querySelector('.block-language-js')!.textContent).toBe('mine');
  });
});

describe('what a processor sees, by sort order', () => {
  beforeAll(async () => {
    await loadPrismLanguage('js');
  });

  it('matches the observed table for MarkdownRenderer.render', async () => {
    const seen: Record<string, Record<string, boolean>> = {};
    const probe = (name: string) => (el: HTMLElement) => {
      seen[name] = {
        frontmatterHidden: (el.querySelector('pre.frontmatter') as HTMLElement).style.display === 'none',
        copyButton: el.querySelector('button.copy-code-button') !== null,
        calloutIcon: el.querySelector('.callout-icon svg') !== null,
        dir: el.querySelector('h1')!.hasAttribute('dir'),
        anchorTarget: el.querySelector('a.internal-link')!.getAttribute('target') === '_blank',
        tokens: el.querySelector('code.language-js .token') !== null,
        codeLoaded: el.querySelector('code.language-js')!.classList.contains('is-loaded'),
        embedLoaded: el.querySelector('.internal-embed.is-loaded') !== null,
      };
    };
    register(probe('early'), -100);
    register(probe('default'));
    register(probe('late'), 100);
    const source = fs.readFileSync(path.join(sources, '30-postprocess.md'), 'utf8');
    await MarkdownRenderer.render(fakeApp().app, source, container(), '30-postprocess.md', new Component());

    const early = { frontmatterHidden: false, copyButton: false, calloutIcon: false, dir: false, anchorTarget: true, tokens: false, codeLoaded: false, embedLoaded: false };
    expect(seen.early).toEqual(early);
    expect(seen.default).toEqual({ ...early, frontmatterHidden: true, copyButton: true, calloutIcon: true, dir: true });
    expect(seen.late).toEqual({ ...early, frontmatterHidden: true, copyButton: true, calloutIcon: true, dir: true, tokens: true, codeLoaded: true });
  });
});

describe('MarkdownRenderer.render output matches the captures', () => {
  const names = fs
    .readdirSync(fixtures)
    .filter((file) => file.endsWith('.render.html'))
    .map((file) => file.replace('.render.html', ''));

  // Parts of a capture that are knowingly different here, as selectors dropped from both sides.
  const DROP: Record<string, string[]> = {
    // The dangling `==` quirk of markdown.md §9 is not reproduced by the parser.
    '08-inline-formatting': ['p:first-child'],
    // A note embedding itself: the reference nests copies down to the depth limit, we show a card.
    '31-embeds-fold': ['p:has(> [src="31-embeds-fold"])'],
  };

  // Attributes we add for keyboard and screen-reader users, which the captures do not have.
  const OWN_ATTRIBUTES: Array<[string, string[]]> = [
    ['button.copy-code-button', ['type', 'aria-label']],
    ['.callout-title', ['role', 'tabindex', 'aria-expanded']],
    ['.internal-embed', ['role', 'tabindex', 'aria-label']],
    ['.pdf-embed', ['style']],
  ];

  it('finds the fixtures', () => {
    expect(names.length).toBeGreaterThanOrEqual(20);
  });

  for (const name of names) {
    it(name, async () => {
      const source = fs.readFileSync(path.join(sources, `${name}.md`), 'utf8');
      const fake = fakeApp({ [`${name}.md`]: source });
      const el = container();
      let docId = '';
      register((_target, ctx) => {
        docId = ctx.docId;
      });
      await MarkdownRenderer.render(fake.app, source, el, `${name}.md`, new Component());

      const options = {
        drop: DROP[name] ?? [],
        // Diagrams and the PDF viewer are drawn by their libraries (and not at all without layout).
        hollow: ['.mermaid', '.pdf-embed'],
        // `playsinline` is ours (iPhone); `overflow` is set by the reference's MathJax build.
        ignoreAttributes: ['playsinline', 'overflow'],
        ignoreAttributesOn: OWN_ATTRIBUTES,
        ignoreClasses: ['node-insert-event'],
        docId,
      };
      const want = parseCapture(fs.readFileSync(path.join(fixtures, `${name}.render.html`), 'utf8'));
      expect(normalizeDom(el, options)).toBe(normalizeDom(want, options));
    });
  }
});
