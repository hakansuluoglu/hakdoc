// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Component } from '../base/component';
import { externalEmbedUrl, textDirection } from './post-processors';
import { MarkdownRenderer } from './renderer';
import { createFakeApp } from './testing';

async function render(markdown: string, files: Record<string, string> = {}): Promise<HTMLElement> {
  const { app } = createFakeApp({ 'Note.md': markdown, ...files });
  const el = document.body.createDiv({ cls: 'markdown-rendered' });
  await MarkdownRenderer.render(app, markdown, el, 'Note.md', new Component());
  return el;
}

beforeAll(() => {
  Object.defineProperty(HTMLImageElement.prototype, 'complete', { configurable: true, get: () => true });
});

afterEach(() => {
  document.body.replaceChildren();
  document.body.className = '';
  vi.restoreAllMocks();
});

describe('footnotes', () => {
  it('suffixes ids and links with the document id, once', async () => {
    const { app } = createFakeApp({});
    const el = document.body.createDiv();
    await MarkdownRenderer.render(app, 'A[^1] B[^1]\n\n[^1]: note', el, 'Note.md', new Component());
    const first = el.querySelector('sup.footnote-ref')!;
    const docId = /^fnref-1-([0-9a-f]{16})$/.exec(first.id)![1]!;
    expect(first.getAttribute('data-footnote-id')).toBe(first.id);
    expect(el.querySelector('sup a')!.getAttribute('href')).toBe(`#fn-1-${docId}`);
    expect(el.querySelectorAll('sup.footnote-ref')[1]!.id).toBe(`fnref-1-1-${docId}`);
    expect(el.querySelector('section.footnotes li')!.id).toBe(`fn-1-${docId}`);
    expect(Array.from(el.querySelectorAll('a.footnote-backref')).map((a) => a.getAttribute('href'))).toEqual([
      `#fnref-1-${docId}`,
      `#fnref-1-1-${docId}`,
    ]);

    // A second render into the same element sees the first one's output again and leaves it alone.
    await MarkdownRenderer.render(app, 'C[^x]\n\n[^x]: other', el, 'Note.md', new Component());
    expect(first.id).toBe(`fnref-1-${docId}`);
    expect(el.querySelector('sup a')!.getAttribute('href')).toBe(`#fn-1-${docId}`);
    const ids = Array.from(el.querySelectorAll('[id]')).map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('code blocks', () => {
  it('adds a labelled copy button that copies the code without its trailing newline', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const el = await render('```\nline one\nline two\n```');
    const button = el.querySelector('pre > button.copy-code-button') as HTMLButtonElement;
    expect(button.getAttribute('aria-label')).toBe('Copy');
    expect(button.querySelector('svg.svg-icon.lucide-copy')).not.toBeNull();
    button.click();
    expect(writeText).toHaveBeenCalledWith('line one\nline two');
    await Promise.resolve();
    await Promise.resolve();
    expect(button.getAttribute('aria-label')).toBe('Copied');
  });

  it('marks an unknown language as loaded without tokens and leaves a block without language alone', async () => {
    const el = await render('```nosuchlang\nplain\n```\n\n```\nbare\n```');
    const [unknown, bare] = Array.from(el.querySelectorAll('pre'));
    expect(unknown!.className).toBe('language-nosuchlang');
    expect(unknown!.querySelector('code')!.className).toBe('language-nosuchlang is-loaded');
    expect(unknown!.querySelector('.token')).toBeNull();
    expect(bare!.className).toBe('');
    expect(bare!.querySelector('code')!.className).toBe('');
  });

  it('keeps leading whitespace and blank lines of highlighted code', async () => {
    const code = '\n    indented();\n\n\tif (a < b && c > d) { return "x"; }\n';
    const el = await render(`\`\`\`js${code}\`\`\``);
    expect(el.querySelector('code')!.textContent).toBe(code.slice(1));
    expect(el.querySelector('code .token')).not.toBeNull();
  });

  it('shows the source when a diagram cannot be drawn', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // jsdom has no layout, so Mermaid fails; what matters is the fallback and that it is text.
    const el = await render('```mermaid\ngraph TD\n  A["<img src=x onerror=alert(1)>"] --> B\n```');
    const host = el.querySelector('div.mermaid')!;
    expect(el.querySelector('pre > code.language-mermaid')).toBeNull();
    if (!host.querySelector('svg')) {
      expect(host.querySelector('.mermaid-error')).not.toBeNull();
      expect(host.querySelector('pre code')!.textContent).toContain('graph TD');
    }
    expect(host.querySelector('img')).toBeNull();
  }, 30_000);
});

describe('images', () => {
  it('sets a referrer policy on plain images', async () => {
    const el = await render('![alt|64x32](https://example.com/a.png "Title")');
    const image = el.querySelector('img')!;
    expect(image.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(image.getAttribute('alt')).toBe('alt');
    expect(image.getAttribute('width')).toBe('64');
    expect(image.getAttribute('height')).toBe('32');
    expect(image.getAttribute('title')).toBe('Title');
    expect(image.closest('.internal-embed')).toBeNull();
  });

  it('turns a video or post address in image position into a sandboxed frame', async () => {
    const el = await render('![clip|320x180](https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s)\n\n![](https://x.com/someone/status/1234567890)');
    const frames = Array.from(el.querySelectorAll('iframe'));
    expect(frames).toHaveLength(2);
    expect(el.querySelector('img')).toBeNull();
    expect(frames[0]!.classList.contains('external-embed')).toBe(true);
    expect(frames[0]!.getAttribute('src')).toBe('https://www.youtube.com/embed/dQw4w9WgXcQ?start=42');
    expect(frames[0]!.getAttribute('width')).toBe('320');
    expect(frames[0]!.getAttribute('height')).toBe('180');
    expect(frames[0]!.getAttribute('title')).toBe('clip');
    expect(frames[0]!.getAttribute('sandbox')).toBe('allow-forms allow-presentation allow-same-origin allow-scripts allow-modals');
    expect(frames[1]!.getAttribute('src')).toBe('https://platform.twitter.com/embed/Tweet.html?id=1234567890&theme=light');
  });

  it('recognises only real player addresses', () => {
    expect(externalEmbedUrl('https://youtu.be/dQw4w9WgXcQ')).toBe('https://www.youtube.com/embed/dQw4w9WgXcQ');
    expect(externalEmbedUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ')).toBe('https://www.youtube.com/embed/dQw4w9WgXcQ');
    expect(externalEmbedUrl('https://www.youtube.com/watch?v=x"onload="alert(1)')).toBeNull();
    expect(externalEmbedUrl('https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(externalEmbedUrl('https://example.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(externalEmbedUrl('javascript:alert(1)')).toBeNull();
    expect(externalEmbedUrl('pixel.png')).toBeNull();
    expect(externalEmbedUrl('https://twitter.com/someone')).toBeNull();
  });

  it('resolves the relative source of raw media elements against the vault', async () => {
    const el = await render('<img src="sub/pic%20one.png" width="10">\n\n<video src="clip.mp4"></video>\n\n<img src="https://example.com/x.png">\n\n<img src="missing.png">', {
      'assets/sub/pic one.png': '',
      'clip.mp4': '',
    });
    const [vaultImage, remote, missing] = Array.from(el.querySelectorAll('img'));
    expect(vaultImage!.getAttribute('src')).toBe('/resource/assets/sub/pic%20one.png?1');
    expect(el.querySelector('video')!.getAttribute('src')).toBe('/resource/clip.mp4?1');
    expect(remote!.getAttribute('src')).toBe('https://example.com/x.png');
    expect(missing!.getAttribute('src')).toBe('missing.png');
  });
});

describe('callouts', () => {
  it('picks the icon by type, with the default for unknown types', async () => {
    const el = await render('> [!warning] W\n\n> [!faq] Q\n\n> [!quote] C\n\n> [!custom-type] U\n\n> [!note]');
    const icons = Array.from(el.querySelectorAll('.callout-icon > svg')).map((svg) => svg.getAttribute('class'));
    expect(icons).toEqual(['svg-icon lucide-alert-triangle', 'svg-icon lucide-help-circle', 'svg-icon lucide-quote', 'svg-icon lucide-pencil', 'svg-icon lucide-pencil']);
    expect(el.querySelectorAll('.callout-fold')).toHaveLength(0);
    expect(el.querySelector('.callout.is-collapsible')).toBeNull();
  });

  it('prefers data-callout-icon, then the stylesheet, then the table', async () => {
    const style = document.head.createEl('style');
    style.textContent = '.callout[data-callout="styled"] { --callout-icon: lucide-star; }';
    const el = await render('<div class="callout" data-callout="note" data-callout-icon="lucide-rocket"><div class="callout-title"><div class="callout-icon"></div></div></div>\n\n> [!styled] S');
    style.remove();
    const icons = Array.from(el.querySelectorAll('.callout-icon > svg')).map((svg) => svg.getAttribute('class'));
    expect(icons).toEqual(['svg-icon lucide-rocket', 'svg-icon lucide-star']);
  });

  it('folds: classes, hidden content, and a title that toggles by click and by keyboard', async () => {
    const el = await render('> [!faq]- Closed\n> Hidden body.\n\n> [!tip]+ Open\n> Shown body with [[Link]].');
    const [closed, open] = Array.from(el.querySelectorAll<HTMLElement>('.callout'));
    const content = (callout: HTMLElement): HTMLElement => callout.querySelector('.callout-content') as HTMLElement;
    const title = (callout: HTMLElement): HTMLElement => callout.querySelector('.callout-title') as HTMLElement;

    expect(closed!.className).toBe('callout is-collapsible is-collapsed');
    expect(title(closed!).querySelector('.callout-fold')!.className).toBe('callout-fold is-collapsed');
    expect(title(closed!).querySelector('.callout-fold svg.lucide-chevron-down')).not.toBeNull();
    expect(content(closed!).style.display).toBe('none');
    expect(open!.className).toBe('callout is-collapsible');
    expect(content(open!).style.display).toBe('');
    // The fold control comes last in the title.
    expect(Array.from(title(open!).children).map((child) => child.className)).toEqual(['callout-icon', 'callout-title-inner', 'callout-fold']);

    title(closed!).click();
    expect(closed!.classList.contains('is-collapsed')).toBe(false);
    expect(content(closed!).style.display).toBe('');
    expect(title(closed!).getAttribute('aria-expanded')).toBe('true');

    expect(title(open!).getAttribute('tabindex')).toBe('0');
    title(open!).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(open!.classList.contains('is-collapsed')).toBe(true);
    expect(content(open!).style.display).toBe('none');
    title(open!).dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(open!.classList.contains('is-collapsed')).toBe(false);
  });

  it('does not fold when a link in the title is clicked', async () => {
    const el = await render('> [!note]- See [[Other]]\n> Body.');
    const callout = el.querySelector('.callout') as HTMLElement;
    (callout.querySelector('.callout-title a') as HTMLElement).click();
    expect(callout.classList.contains('is-collapsed')).toBe(true);
  });

  it('handles nested callouts independently', async () => {
    const el = await render('> [!question]+ Outer\n> Outer body.\n> > [!todo]- Inner\n> > Inner body.');
    const outer = el.querySelector('.callout') as HTMLElement;
    const inner = outer.querySelector('.callout-content > .callout') as HTMLElement;
    expect(outer.classList.contains('is-collapsed')).toBe(false);
    expect(inner.classList.contains('is-collapsed')).toBe(true);
    (inner.querySelector('.callout-title') as HTMLElement).click();
    expect(inner.classList.contains('is-collapsed')).toBe(false);
    expect(outer.classList.contains('is-collapsed')).toBe(false);
    expect(outer.querySelectorAll(':scope > .callout-title > .callout-fold')).toHaveLength(1);
  });
});

describe('text direction', () => {
  it('reads the first strongly directional character', () => {
    expect(textDirection('Latin text')).toBe('ltr');
    expect(textDirection('123 Ünïcödé')).toBe('ltr');
    expect(textDirection('  שלום world')).toBe('rtl');
    expect(textDirection('مرحبا')).toBe('rtl');
    expect(textDirection('123 … !')).toBe('auto');
    expect(textDirection('')).toBe('auto');
  });

  it('puts dir="auto" on text blocks but not on a paragraph inside a quote or list item', async () => {
    const el = await render('# H\n\nP\n\n> quoted\n\n- a\n\n  loose\n\n> [!note] T\n> body');
    const withDir = Array.from(el.querySelectorAll('[dir]')).map((node) => `${node.localName}${node.className ? `.${node.className}` : ''}`);
    expect(withDir).toEqual(['h1', 'p', 'blockquote', 'li', 'div.callout-title', 'p']);
    expect(el.querySelector('blockquote > p')!.hasAttribute('dir')).toBe(false);
    expect(el.querySelector('li > p')!.hasAttribute('dir')).toBe(false);
    expect(el.querySelector('.callout-content > p')!.getAttribute('dir')).toBe('auto');
  });
});
