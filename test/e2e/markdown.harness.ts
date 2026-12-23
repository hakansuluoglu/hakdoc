// Page-side half of test/e2e/markdown.spec.ts: the rendering modules plus a fake app, published on
// `window.HakDocMarkdown`. Built with the web Vite config by the spec itself; not part of the app.
import { installGlobals } from '../../web/src/obsidian/base/globals';
import { Component } from '../../web/src/obsidian/base/component';
import { loadMathJax, loadPrismLanguage } from '../../web/src/obsidian/base/loaders';
import { parseMarkdown } from '../../shared/markdown/parse.ts';
import { registerBuiltins } from '../../web/src/obsidian/markdown/builtins';
import { scopeDiagramCss } from '../../web/src/obsidian/markdown/post-processors';
import { MarkdownPreviewView } from '../../web/src/obsidian/markdown/preview-view';
import { MarkdownRenderChild } from '../../web/src/obsidian/markdown/render-child';
import { MarkdownPreviewRenderer, MarkdownRenderer } from '../../web/src/obsidian/markdown/renderer';
import { createFakeApp, type FakeApp } from '../../web/src/obsidian/markdown/testing';

installGlobals(window);

interface Opened {
  fake: FakeApp;
  view: MarkdownPreviewView;
  owner: { changes: string[]; scrolls: number; contentEl: HTMLElement };
}

/** A reading view on a fake app, mounted in `#host` (or left detached). */
function openView(notePath: string, files: Record<string, string>, options: { attach?: boolean } = {}): Opened {
  const fake = createFakeApp({ [notePath]: '', ...files });
  const contentEl = createDiv({ cls: 'view-content' });
  if (options.attach !== false) document.getElementById('host')!.appendChild(contentEl);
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
  return { fake, view, owner };
}

/** A long note of about `lines` lines with every common construct, deterministic. */
function longNote(lines: number): string {
  const out: string[] = ['---', 'title: Long note', 'tags: [perf]', '---', ''];
  let block = 0;
  while (out.length < lines) {
    block++;
    if (block % 12 === 1) out.push(`## Section ${block}`, '');
    switch (block % 6) {
      case 0:
        out.push(`- item one of block ${block} with [[Target Note]]`, '- [ ] a task', '  - nested item', '- [x] done task', '');
        break;
      case 1:
        out.push(`Paragraph ${block} with **bold**, *emphasis*, \`code\`, a #tag-${block % 7} and a [[Missing ${block}|missing link]].`, '');
        break;
      case 2:
        out.push('```js', `const block${block} = ${block}; // comment`, 'function demo(a, b) {', '  return a + b;', '}', '```', '');
        break;
      case 3:
        out.push(`> [!note] Callout ${block}`, `> Body of callout ${block} with ==highlight==.`, '');
        break;
      case 4:
        out.push('| a | b |', '|---|---|', `| ${block} | value |`, '');
        break;
      default:
        out.push(`Line one of block ${block}`, `line two with a [link](https://example.com/${block})`, 'line three ends here.', '');
    }
  }
  out.push('End of note.');
  return out.join('\n');
}

const api = {
  Component,
  MarkdownPreviewRenderer,
  MarkdownPreviewView,
  MarkdownRenderChild,
  MarkdownRenderer,
  createFakeApp,
  loadMathJax,
  loadPrismLanguage,
  longNote,
  openView,
  parseMarkdown,
  registerBuiltins,
  scopeDiagramCss,
};

(window as unknown as { HakDocMarkdown: typeof api }).HakDocMarkdown = api;
