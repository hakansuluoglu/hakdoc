// @vitest-environment jsdom
// Nothing a note contains may reach the DOM as script, an event handler, or a script URL: not through
// raw HTML, link targets, attribute values the serialiser builds from note text, or markup that a
// later stage (icons from CSS, highlighted code, diagrams) inserts.
import type * as O from 'obsidian';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Component } from '../base/component';
import { loadPrismLanguage } from '../base/loaders';
import { sanitizeDiagram } from './post-processors';
import { MarkdownPreviewView } from './preview-view';
import { MarkdownRenderer } from './renderer';
import { createFakeApp } from './testing';

const SCRIPT_URL = /^\s*(?:javascript|vbscript|data):/i;

function audit(root: Element): { handlers: string[]; scriptUrls: string[]; forbidden: string[] } {
  const handlers: string[] = [];
  const scriptUrls: string[] = [];
  const forbidden: string[] = [];
  for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
    if (['script', 'style', 'object', 'embed', 'link', 'base', 'meta'].includes(el.localName)) forbidden.push(el.localName);
    for (const name of el.getAttributeNames()) {
      const value = el.getAttribute(name) ?? '';
      if (name.toLowerCase().startsWith('on')) handlers.push(`${el.localName}[${name}]`);
      if (['href', 'xlink:href', 'src', 'action', 'formaction', 'srcdoc'].includes(name.toLowerCase()) && SCRIPT_URL.test(value)) {
        // A data URL as the source of an image or media element is loaded as that medium and
        // nothing else; anywhere else it could be a document.
        const inertData = /^\s*data:/i.test(value) && name === 'src' && ['img', 'audio', 'video', 'source'].includes(el.localName);
        if (!inertData) scriptUrls.push(`${el.localName}[${name}=${value}]`);
      }
    }
  }
  return { handlers, scriptUrls, forbidden };
}

const CLEAN = { handlers: [], scriptUrls: [], forbidden: [] };

const PAYLOADS: Record<string, string> = {
  'raw script': '<script>window.__pwned = 1</script>\n\ntext',
  'raw handlers': '<div onclick="alert(1)">x</div>\n\n<img src=x onerror="alert(1)">\n\n<svg onload="alert(1)"><a xlink:href="javascript:alert(1)">x</a></svg>',
  'raw script URLs': '<a href="javascript:alert(1)">a</a> <a href="JaVa\tScRiPt:alert(1)">b</a> <iframe src="javascript:alert(1)"></iframe> <form action="javascript:alert(1)"><button formaction="javascript:alert(1)">x</button></form>',
  'raw style and friends': '<style>*{display:none}</style>\n\n<link rel="stylesheet" href="https://evil.example/x.css">\n\n<base href="https://evil.example/">\n\n<object data="x"></object><embed src="x">',
  'iframe srcdoc': '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  'markdown link': '[a](javascript:alert(1)) [b](JAVASCRIPT:alert(1)) [c](data:text/html,<script>alert(1)</script>) [d](vbscript:msgbox(1))',
  'markdown image': '![x](javascript:alert(1)) ![y](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
  'autolink': '<javascript:alert(1)>',
  'wikilink target': '[[javascript:alert(1)]] [[javascript:alert(1)|alias]] ![[javascript:alert(1)]]',
  'reference link': '[a][x] ![b][x]\n\n[x]: javascript:alert(1)',
  'attribute breakout in a wikilink': '[[a" onmouseover="alert(1)|x]] [[b|" onclick="alert(1)]] ![[c" onerror="alert(1)]]',
  'attribute breakout in a heading': '# Title " onmouseover="alert(1)\n\n## `<img src=x onerror=alert(1)>`',
  'attribute breakout in a callout': '> [!note" onmouseover="alert(1)|meta" onclick="alert(1)] Title <img src=x onerror=alert(1)>\n> Body',
  'attribute breakout in code': '```js" onmouseover="alert(1)\nlet a = "<img src=x onerror=alert(1)>";\n```',
  'attribute breakout in a tag and a footnote': '#tag"onmouseover=alert(1) and note[^a"onclick="alert(1)]\n\n[^a"onclick="alert(1)]: def <img src=x onerror=alert(1)>',
  'markup inside inline constructs': '==<img src=x onerror=alert(1)>== `<script>alert(1)</script>` $<img src=x onerror=alert(1)>$ ^[<img src=x onerror=alert(1)>]',
  'markup in a table and a task': '| <img src=x onerror=alert(1)> |\n|---|\n| [x](javascript:alert(1)) |\n\n- [<] <img src=x onerror=alert(1)>',
  'frontmatter': '---\ntitle: "<img src=x onerror=alert(1)>"\ncssclasses: ["x\\" onmouseover=\\"alert(1)"]\n---\n\n<img src=x onerror=alert(1)>',
  'unclosed markup swallowing what follows': '<div><a href="javascript:alert(1)"\n\n[[Target]] <script>alert(1)',
};

beforeAll(async () => {
  Object.defineProperty(HTMLImageElement.prototype, 'complete', { configurable: true, get: () => true });
  await loadPrismLanguage('js');
});

afterEach(() => {
  document.body.replaceChildren();
  delete (window as unknown as { __pwned?: unknown }).__pwned;
  vi.restoreAllMocks();
});

describe('MarkdownRenderer.render keeps payloads inert', () => {
  for (const [name, markdown] of Object.entries(PAYLOADS)) {
    it(name, async () => {
      const { app } = createFakeApp({ 'Target.md': 'target', 'Note.md': markdown });
      const el = document.body.createDiv({ cls: 'markdown-rendered' });
      await MarkdownRenderer.render(app, markdown, el, 'Note.md', new Component());
      expect(audit(el)).toEqual(CLEAN);
      expect((window as unknown as { __pwned?: unknown }).__pwned).toBeUndefined();
    });
  }
});

describe('the reading view keeps payloads inert', () => {
  for (const [name, markdown] of Object.entries(PAYLOADS)) {
    it(name, async () => {
      const fake = createFakeApp({ 'Target.md': 'target', 'Note.md': markdown });
      const view = new MarkdownPreviewView({ app: fake.app, file: fake.file('Note.md'), contentEl: document.body.createDiv(), hoverPopover: null });
      view.set(markdown, true);
      await view.whenRendered();
      expect(audit(view.containerEl)).toEqual(CLEAN);
      view.unload();
    });
  }

  it('does not let cssclasses carry anything but class names onto the root', async () => {
    const markdown = '---\ncssclasses:\n  - "ok-class"\n  - "bad class"\n  - "x\\"onmouseover=\\"alert(1)"\n---\n\ntext';
    const fake = createFakeApp({ 'Note.md': markdown });
    const view = new MarkdownPreviewView({ app: fake.app, file: fake.file('Note.md'), contentEl: document.body.createDiv(), hoverPopover: null });
    view.set(markdown, true);
    await view.whenRendered();
    expect(view.previewEl.classList.contains('ok-class')).toBe(true);
    expect(view.previewEl.getAttributeNames().sort()).toEqual(['class', 'tabindex']);
    view.unload();
  });
});

describe('links never act on a script URL', () => {
  it('opens an internal link as link text and never navigates to it', async () => {
    const fake = createFakeApp({ 'Note.md': '' });
    const view = new MarkdownPreviewView({ app: fake.app, file: fake.file('Note.md'), contentEl: document.body.createDiv(), hoverPopover: null });
    const markdown = '[[javascript:alert(1)]] and <a class="internal-link" href="javascript:alert(2)" data-href="Spoofed">raw</a> and <a class="external-link" data-href="javascript:alert(3)">no href</a>';
    view.set(markdown, true);
    await view.whenRendered();
    const links = Array.from(view.sizerEl.querySelectorAll('a')) as HTMLAnchorElement[];
    const prevented = links.map((link) => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(event);
      return event.defaultPrevented;
    });
    // Internal links go to the workspace with their link text; the anchor without an `href` does nothing.
    expect(fake.opened.map((call) => call.linktext)).toEqual(['javascript:alert(1)', 'Spoofed']);
    expect(prevented).toEqual([true, true, true]);
    expect(links.every((link) => !SCRIPT_URL.test(link.getAttribute('href') ?? ''))).toBe(true);
    view.unload();
  });

  it('gives every anchor a new browsing context without an opener', async () => {
    const { app } = createFakeApp({});
    const el = document.body.createDiv();
    await MarkdownRenderer.render(app, '[a](https://example.com) <a href="https://example.org" target="_self" rel="opener">b</a> https://example.net', el, 'Note.md', new Component());
    const anchors = Array.from(el.querySelectorAll('a'));
    expect(anchors).toHaveLength(3);
    for (const anchor of anchors) expect(anchor.getAttribute('target')).toBe('_blank');
    expect(anchors[0]!.getAttribute('rel')).toBe('noopener nofollow');
    // A `rel` the note wrote is kept, minus `opener` and always with `noopener`.
    expect(anchors[1]!.getAttribute('rel')).toBe('noopener');
    expect(anchors[2]!.getAttribute('rel')).toBe('noopener nofollow');
  });

  it('adds noopener on activation to an anchor that reached a container some other way', async () => {
    const { app } = createFakeApp({});
    const container = document.body.createDiv();
    const anchor = container.createEl('a', { text: 'x', attr: { href: 'https://example.org', rel: 'opener' } });
    const { MarkdownPreviewRenderer } = await import('./renderer');
    MarkdownPreviewRenderer.registerDomEvents(container, { app, sourcePath: 'Note.md' });
    document.addEventListener('click', (event) => event.preventDefault(), { once: true });
    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(anchor.getAttribute('target')).toBe('_blank');
    expect((anchor.getAttribute('rel') ?? '').split(' ')).toContain('noopener');
  });
});

describe('markup inserted after sanitising', () => {
  it('sanitises an inline SVG icon taken from --callout-icon', async () => {
    const { app } = createFakeApp({});
    const el = document.body.createDiv();
    const style = document.head.createEl('style');
    style.textContent = '.callout[data-callout="evil"] { --callout-icon: \'<svg onload="window.__pwned=1"><script>window.__pwned=2</script><a href="javascript:alert(1)"><circle r="4"/></a></svg>\'; }';
    await MarkdownRenderer.render(app, '> [!evil] T\n> body', el, 'Note.md', new Component());
    style.remove();
    expect(audit(el)).toEqual(CLEAN);
    expect((window as unknown as { __pwned?: unknown }).__pwned).toBeUndefined();
  });

  it('sanitises a data-callout-icon attribute written in raw HTML', async () => {
    const { app } = createFakeApp({});
    const el = document.body.createDiv();
    const html = '<div class="callout" data-callout="x" data-callout-icon=\'<svg onload="alert(1)"><script>alert(2)</script></svg>\'><div class="callout-title"><div class="callout-icon"></div><div class="callout-title-inner">T</div></div></div>';
    await MarkdownRenderer.render(app, html, el, 'Note.md', new Component());
    expect(el.querySelector('.callout-icon svg')).not.toBeNull();
    expect(audit(el)).toEqual(CLEAN);
  });

  it('keeps highlighted code as text', async () => {
    const { app } = createFakeApp({});
    const el = document.body.createDiv();
    const code = 'const a = "</code><img src=x onerror=alert(1)>"; // <script>alert(1)</script>';
    await MarkdownRenderer.render(app, `\`\`\`js\n${code}\n\`\`\``, el, 'Note.md', new Component());
    expect(el.querySelector('code .token')).not.toBeNull();
    expect(el.querySelector('code')!.textContent).toBe(`${code}\n`);
    expect(el.querySelectorAll('img, script')).toHaveLength(0);
    expect(audit(el)).toEqual(CLEAN);
  });

  it('strips script, handlers and script URLs from a diagram', () => {
    const fragment = sanitizeDiagram(
      '<svg id="d1" xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><style>#d1 .node{fill:red} body{display:none}</style><script>alert(2)</script>' +
        '<a href="javascript:alert(3)"><text>label</text></a>' +
        '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(4)"><span>html label</span></div></foreignObject></svg>',
      'd1',
    );
    const host = document.body.createDiv();
    host.appendChild(fragment);
    expect(host.querySelector('svg')).not.toBeNull();
    expect(host.textContent).toContain('label');
    expect(host.querySelectorAll('script')).toHaveLength(0);
    const report = audit(host);
    expect(report.handlers).toEqual([]);
    expect(report.scriptUrls).toEqual([]);
    // A stylesheet that could not be checked rule by rule is not kept at all.
    for (const style of Array.from(host.querySelectorAll('style'))) expect(style.textContent).not.toContain('body');
  });
});

describe('embeds of hostile files', () => {
  it('renders an embedded note through the same gate', async () => {
    const hostile = '<img src=x onerror="window.__pwned=1"> [x](javascript:alert(1))\n\n<script>window.__pwned=2</script>';
    const fake = createFakeApp({ 'Hostile.md': hostile, 'Note.md': '![[Hostile]]' });
    const el = document.body.createDiv();
    await MarkdownRenderer.render(fake.app, '![[Hostile]]', el, 'Note.md', new Component());
    expect(el.querySelector('.markdown-embed .markdown-preview-view')).not.toBeNull();
    expect(audit(el)).toEqual(CLEAN);
    expect((window as unknown as { __pwned?: unknown }).__pwned).toBeUndefined();
  });

  it('takes file names as text', async () => {
    const name = '<img src=x onerror=alert(1)>.csv';
    const fake = createFakeApp({ [name]: 'a,b', 'Note.md': '' });
    const el = document.body.createDiv();
    await MarkdownRenderer.render(fake.app, `![[${name}]] ![[<b>missing</b>]]`, el, 'Note.md', new Component() as O.Component);
    expect(el.querySelectorAll('img, b')).toHaveLength(0);
    expect(audit(el)).toEqual(CLEAN);
  });
});
