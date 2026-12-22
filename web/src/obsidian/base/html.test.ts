// @vitest-environment jsdom
// DOMPurify reads node properties through prototype getters that happy-dom does not provide (it
// would let everything through there), so this file runs under jsdom, which the library supports.
import { describe, expect, it } from 'vitest';
import { getSanitizer, htmlToMarkdown, installHtmlGlobals, sanitizeHTMLToDom, sanitizeHtml } from './html';

function dom(html: string): HTMLElement {
  const host = document.createElement('div');
  host.appendChild(sanitizeHTMLToDom(html));
  return host;
}

describe('sanitizeHTMLToDom', () => {
  it('returns a DocumentFragment owned by the live document', () => {
    const fragment = sanitizeHTMLToDom('<p>one</p><p>two</p>');
    expect(fragment).toBeInstanceOf(DocumentFragment);
    expect(fragment.ownerDocument).toBe(document);
    expect(fragment.childNodes.length).toBe(2);
    expect((fragment.firstChild as Element).ownerDocument).toBe(document);
  });

  it('removes script elements, event handler attributes and javascript: URLs', () => {
    const host = dom(
      '<p onclick="steal()">a<script>alert(1)</script><img src="x" onerror="alert(1)">' +
        '<a href="javascript:alert(1)">j</a><a href="  JaVaScRiPt:alert(1)">k</a><svg onload="x()"><circle r="1"/></svg></p>',
    );
    expect(host.querySelector('script')).toBeNull();
    expect(host.innerHTML).not.toMatch(/onclick|onerror|onload|alert/i);
    for (const a of Array.from(host.querySelectorAll('a'))) expect(a.hasAttribute('href')).toBe(false);
    expect(host.querySelector('img')?.getAttribute('src')).toBe('x');
    expect(host.querySelector('svg circle')).not.toBeNull();
  });

  it('rejects data: script URLs but keeps unknown protocols', () => {
    const host = dom(
      '<a id="o" href="obsidian://open?vault=v&file=f">o</a><a id="f" href="file:///tmp/a.md">f</a>' +
        '<a id="z" href="zotero://select/items/1">z</a><a id="d" href="data:text/html,<script>1</script>">d</a>',
    );
    expect(host.querySelector('#o')?.getAttribute('href')).toBe('obsidian://open?vault=v&file=f');
    expect(host.querySelector('#f')?.getAttribute('href')).toBe('file:///tmp/a.md');
    expect(host.querySelector('#z')?.getAttribute('href')).toBe('zotero://select/items/1');
    expect(host.querySelector('#d')?.hasAttribute('href')).toBe(false);
  });

  it('forbids <style>, including its text', () => {
    const host = dom('<style>body { display: none }</style><p style="color: red">x</p>');
    expect(host.querySelector('style')).toBeNull();
    expect(host.textContent).toBe('x');
    // The style attribute is not the style element.
    expect(host.querySelector('p')?.getAttribute('style')).toBe('color: red');
  });

  it('removes object, embed, link, base and meta', () => {
    const host = dom(
      '<object data="x.swf"></object><embed src="x.swf"><link rel="stylesheet" href="x.css">' +
        '<base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example/"><p>kept</p>',
    );
    expect(host.querySelector('object, embed, link, base, meta')).toBeNull();
    expect(host.innerHTML).toBe('<p>kept</p>');
  });

  it('keeps class, id, style, data-* and the usual rich elements', () => {
    const host = dom(
      '<div class="c" id="i" style="color: red" data-x="1" data-tooltip-position="top">' +
        '<form><input type="text" name="n"></form><details><summary>s</summary>d</details>' +
        '<video controls src="v.mp4"></video><audio controls src="a.mp3"></audio>' +
        '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg></div>',
    );
    const div = host.querySelector('div');
    expect(div?.className).toBe('c');
    expect(div?.id).toBe('i');
    expect(div?.getAttribute('style')).toBe('color: red');
    expect(div?.getAttribute('data-x')).toBe('1');
    expect(div?.getAttribute('data-tooltip-position')).toBe('top');
    for (const selector of ['form', 'input', 'details', 'summary', 'video', 'audio', 'svg', 'path']) {
      expect(host.querySelector(selector), selector).not.toBeNull();
    }
  });

  it('forces target=_blank on every anchor and adds rel only when missing', () => {
    const host = dom(
      '<a id="a" href="https://a.example">a</a><a id="b" href="https://b.example" target="_self">b</a>' +
        '<a id="c" href="https://c.example" rel="me">c</a><a id="d">d</a>',
    );
    for (const a of Array.from(host.querySelectorAll('a'))) expect(a.getAttribute('target'), a.id).toBe('_blank');
    expect(host.querySelector('#a')?.getAttribute('rel')).toBe('noopener nofollow');
    expect(host.querySelector('#b')?.getAttribute('rel')).toBe('noopener nofollow');
    expect(host.querySelector('#c')?.getAttribute('rel')).toBe('me');
    expect(host.querySelector('#d')?.getAttribute('rel')).toBe('noopener nofollow');
  });

  it('allows iframes and gives one without sandbox the default sandbox', () => {
    const host = dom('<iframe src="https://www.example.com/embed/1" frameborder="0" allowfullscreen width="560"></iframe>');
    const iframe = host.querySelector('iframe');
    expect(iframe?.getAttribute('src')).toBe('https://www.example.com/embed/1');
    expect(iframe?.getAttribute('frameborder')).toBe('0');
    expect(iframe?.hasAttribute('allowfullscreen')).toBe(true);
    expect(iframe?.getAttribute('sandbox')).toBe(
      'allow-forms allow-presentation allow-same-origin allow-scripts allow-modals',
    );
    expect(iframe?.hasAttribute('allow')).toBe(false);
  });

  it('filters a given iframe sandbox and allow list to the permitted tokens', () => {
    const host = dom(
      '<iframe src="https://e.example" ' +
        'sandbox="allow-scripts allow-top-navigation allow-popups allow-downloads allow-forms allow-popups-to-escape-sandbox" ' +
        'allow="camera; fullscreen; microphone *; picture-in-picture; geolocation; encrypted-media"></iframe>' +
        '<iframe id="empty" src="https://e.example" sandbox="" allow="camera"></iframe>',
    );
    const [first, second] = Array.from(host.querySelectorAll('iframe'));
    expect(first?.getAttribute('sandbox')).toBe('allow-scripts allow-popups allow-forms');
    expect(first?.getAttribute('allow')).toBe('fullscreen; picture-in-picture; encrypted-media');
    // An explicitly empty sandbox is the strictest one and must not be widened to the default.
    expect(second?.getAttribute('sandbox')).toBe('');
    expect(second?.getAttribute('allow')).toBe('');
  });

  it('drops a javascript: iframe source', () => {
    const iframe = dom('<iframe src="javascript:alert(1)"></iframe>').querySelector('iframe');
    expect(iframe?.hasAttribute('src')).toBe(false);
  });

  it('removes comments', () => {
    expect(dom('a<!-- secret -->b').innerHTML).toBe('ab');
  });

  it('tolerates non-string input', () => {
    expect(dom(undefined as unknown as string).innerHTML).toBe('');
    expect(dom(5 as unknown as string).innerHTML).toBe('5');
  });
});

describe('sanitizeHtml', () => {
  it('returns the sanitised markup as a string with the same rules', () => {
    expect(sanitizeHtml('<p onclick="x()">hi<script>1</script></p><style>p{}</style>')).toBe('<p>hi</p>');
    expect(sanitizeHtml('<a href="obsidian://open">o</a>')).toBe(
      '<a href="obsidian://open" target="_blank" rel="noopener nofollow">o</a>',
    );
  });
});

describe('installHtmlGlobals', () => {
  it('publishes the configured instance as window.DOMPurify', () => {
    installHtmlGlobals();
    const published = (window as unknown as { DOMPurify: ReturnType<typeof getSanitizer> }).DOMPurify;
    expect(published).toBe(getSanitizer());
    // Hooks apply to plugin calls too; our allow/forbid lists do not (they are per call).
    expect(published.sanitize('<a href="https://x.example">x</a><img src=x onerror=1>')).toBe(
      '<a href="https://x.example" target="_blank" rel="noopener nofollow">x</a><img src="x">',
    );
    expect(published.sanitize('<iframe src="https://x.example"></iframe>')).toBe('');
  });
});

describe('htmlToMarkdown', () => {
  it('converts headings, emphasis, links and images', () => {
    expect(
      htmlToMarkdown(
        '<h1>Title</h1><h3>Sub</h3><p>Some <strong>bold</strong>, <em>italic</em> and <code>code</code>. ' +
          '<a href="https://example.com/a" title="T">link</a> <img src="i.png" alt="pic"></p><hr><p>end</p>',
      ),
    ).toBe('# Title\n\n### Sub\n\nSome **bold**, *italic* and `code`. [link](https://example.com/a "T") ![pic](i.png)\n\n---\n\nend');
  });

  it('writes strikethrough and highlight', () => {
    expect(htmlToMarkdown('<p><del>a</del> <s>b</s> <strike>c</strike> <mark>d</mark></p>')).toBe('~~a~~ ~~b~~ ~~c~~ ==d==');
  });

  it('writes lists with single-space markers and nested indentation', () => {
    expect(htmlToMarkdown('<ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul>')).toBe('- one\n- two\n  - nested');
    expect(htmlToMarkdown('<ol start="3"><li>three</li><li>four</li></ol>')).toBe('3. three\n4. four');
  });

  it('writes task list items, including a custom status', () => {
    expect(
      htmlToMarkdown(
        '<ul class="contains-task-list">' +
          '<li class="task-list-item"><input type="checkbox"> todo</li>' +
          '<li class="task-list-item is-checked" data-task="x"><input type="checkbox" checked>done</li>' +
          '<li class="task-list-item is-checked" data-task="/"><input type="checkbox" checked> half</li>' +
          '</ul>',
      ),
    ).toBe('- [ ] todo\n- [x] done\n- [/] half');
  });

  it('writes fenced code blocks with the language', () => {
    expect(htmlToMarkdown('<pre><code class="language-js">const a = 1;\nconst b = `x`;\n</code></pre>')).toBe(
      '```js\nconst a = 1;\nconst b = `x`;\n```',
    );
    expect(htmlToMarkdown('<pre class="language-python">print(1)</pre>')).toBe('```python\nprint(1)\n```');
    expect(htmlToMarkdown('<pre><code>```\ninner\n```</code></pre>')).toBe('````\n```\ninner\n```\n````');
  });

  it('writes GFM tables with alignment and escaped pipes', () => {
    expect(
      htmlToMarkdown(
        '<table><thead><tr><th>Name</th><th align="right">Qty</th><th style="text-align: center">Note</th></tr></thead>' +
          '<tbody><tr><td>a|b</td><td>1</td><td>line<br>two</td></tr><tr><td></td><td>2</td><td><b>x</b></td></tr></tbody></table>',
      ),
    ).toBe('| Name | Qty | Note |\n| --- | --: | :-: |\n| a\\|b | 1 | line<br>two |\n|  | 2 | **x** |');
  });

  it('uses the first row as the header of a table without <th>', () => {
    expect(htmlToMarkdown('<p>before</p><table><caption>Cap</caption><tr><td>a</td><td>b</td></tr><tr><td>1</td><td>2</td></tr></table><p>after</p>')).toBe(
      'before\n\nCap\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nafter',
    );
  });

  it('turns internal links, embeds and tags back into Obsidian syntax', () => {
    expect(
      htmlToMarkdown(
        '<p><a class="internal-link" href="Target Note" data-href="Target Note">Target Note</a> ' +
          '<a class="internal-link" data-href="Folder/Note#Heading" href="Folder/Note#Heading">alias</a> ' +
          '<span class="internal-embed" src="pixel.png" alt="pixel.png" width="300" height="200">300x200</span> ' +
          '<a class="tag" href="#project/x">#project/x</a></p>' +
          // A placeholder that has not loaded yet is empty.
          '<p><span class="internal-embed" src="Note#^block"></span></p>',
      ),
    ).toBe('[[Target Note]] [[Folder/Note#Heading|alias]] ![[pixel.png|300x200]] #project/x\n\n![[Note#^block]]');
  });

  it('leaves wikilinks written as text unescaped but escapes other Markdown syntax', () => {
    expect(htmlToMarkdown('<p>See [[Note|alias]] and ![[img.png]], not [brackets] or *stars*.</p>')).toBe(
      'See [[Note|alias]] and ![[img.png]], not \\[brackets\\] or \\*stars\\*.',
    );
  });

  it('drops scripts, styles and document head content', () => {
    expect(htmlToMarkdown('<html><head><title>T</title><style>p{}</style></head><body><p>x</p><script>1</script></body></html>')).toBe('x');
  });

  it('keeps elements that have no Markdown form as HTML', () => {
    expect(htmlToMarkdown('<p>x<sup>2</sup></p><iframe src="https://e.example"></iframe>')).toBe(
      'x<sup>2</sup>\n\n<iframe src="https://e.example"></iframe>',
    );
  });

  it('writes blockquotes and line breaks', () => {
    expect(htmlToMarkdown('<blockquote><p>a<br>b</p></blockquote>')).toBe('> a  \n> b');
  });

  it('accepts an element, a fragment and a document, without modifying them', () => {
    const el = document.createElement('div');
    el.innerHTML = '<h2>H</h2><p>text <b>b</b></p>';
    const before = el.innerHTML;
    expect(htmlToMarkdown(el)).toBe('## H\n\ntext **b**');
    expect(el.innerHTML).toBe(before);

    const fragment = document.createDocumentFragment();
    fragment.appendChild(el.cloneNode(true));
    expect(htmlToMarkdown(fragment)).toBe('## H\n\ntext **b**');
    expect(fragment.childNodes.length).toBe(1);

    const doc = new DOMParser().parseFromString('<html><head><title>T</title></head><body><p>doc</p></body></html>', 'text/html');
    expect(htmlToMarkdown(doc)).toBe('doc');
  });

  it('returns an empty string for empty input', () => {
    expect(htmlToMarkdown('')).toBe('');
  });
});
