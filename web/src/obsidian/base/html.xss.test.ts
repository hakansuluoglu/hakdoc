// @vitest-environment jsdom
// Hostile input against the sanitiser rules of design/compat/markdown.md 2.15. Under happy-dom the
// library lets everything through, so this file must run under jsdom; the first test guards that.
import { describe, expect, it } from 'vitest';
import { getSanitizer, installHtmlGlobals, sanitizeHTMLToDom, sanitizeHtml } from './html';

/** Both entry points must agree, so every payload goes through each of them. */
function both(html: string): Array<{ via: string; host: HTMLElement; markup: string }> {
  const fromString = document.createElement('div');
  fromString.innerHTML = sanitizeHtml(html);
  const fromDom = document.createElement('div');
  fromDom.appendChild(sanitizeHTMLToDom(html));
  return [
    { via: 'sanitizeHtml', host: fromString, markup: fromString.innerHTML },
    { via: 'sanitizeHTMLToDom', host: fromDom, markup: fromDom.innerHTML },
  ];
}

/** Every attribute value in the tree that could carry a URL or code. */
function attributeValues(host: Element): string[] {
  const out: string[] = [];
  for (const el of Array.from(host.querySelectorAll('*'))) {
    for (const name of el.getAttributeNames()) out.push(`${name}=${el.getAttribute(name) ?? ''}`);
  }
  return out;
}

function expectInert(html: string): void {
  for (const { via, host, markup } of both(html)) {
    const label = `${via}: ${html} -> ${markup}`;
    expect(host.querySelector('script, style, object, embed, link, base, meta'), label).toBeNull();
    for (const value of attributeValues(host)) {
      expect(value, label).not.toMatch(/^on/i);
      expect(value.replace(/[\u0000-\u0020]/g, ''), label).not.toMatch(/=(?:java|vb|live)script:/i);
      expect(value.replace(/[\u0000-\u0020]/g, ''), label).not.toMatch(/=data:text\/html/i);
      expect(value, label).not.toMatch(/^srcdoc=/i);
    }
  }
}

describe('sanitiser — the environment really sanitises', () => {
  it('removes a script element (canary: fails where the library is a no-op)', () => {
    expect(getSanitizer().isSupported).toBe(true);
    expect(sanitizeHtml('<p>a</p><script>alert(1)</script>')).toBe('<p>a</p>');
    const fragment = sanitizeHTMLToDom('<p>a</p><script>alert(1)</script>');
    expect(fragment.childNodes.length).toBe(1);
    expect(fragment.querySelector('script')).toBeNull();
  });
});

describe('sanitiser — script execution vectors', () => {
  it.each([
    ['script element', '<script>alert(1)</script>'],
    ['script with src', '<script src="https://evil.example/x.js"></script>'],
    ['img onerror', '<img src=x onerror=alert(1)>'],
    ['svg onload', '<svg onload=alert(1)>'],
    ['svg script', '<svg><script>alert(1)</script></svg>'],
    ['svg script href', '<svg><script href="data:text/javascript,alert(1)"/></svg>'],
    ['body onload', '<body onload=alert(1)>'],
    ['details ontoggle', '<details open ontoggle=alert(1)>x</details>'],
    ['input autofocus onfocus', '<input autofocus onfocus=alert(1)>'],
    ['video source onerror', '<video><source onerror="alert(1)"></video>'],
    ['marquee onstart', '<marquee onstart=alert(1)>x</marquee>'],
    ['upper-case handler', '<p ONCLICK="alert(1)">x</p>'],
    ['javascript: href', '<a href="javascript:alert(1)">x</a>'],
    ['mixed-case javascript:', '<a href="JaVaScRiPt:alert(1)">x</a>'],
    ['entity-encoded javascript:', '<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;alert(1)">x</a>'],
    ['hex-entity javascript:', '<a href="&#x6A;avascript&colon;alert(1)">x</a>'],
    ['tab inside the scheme', '<a href="jav&#x09;ascript:alert(1)">x</a>'],
    ['newline inside the scheme', '<a href="jav&#x0A;ascript:alert(1)">x</a>'],
    ['leading control characters', '<a href="&#1;&#32;javascript:alert(1)">x</a>'],
    ['vbscript:', '<a href="vbscript:msgbox(1)">x</a>'],
    ['data:text/html link', '<a href="data:text/html,<script>alert(1)</script>">x</a>'],
    ['form action', '<form action="javascript:alert(1)"><input type=submit></form>'],
    ['button formaction', '<form><button formaction="javascript:alert(1)">x</button></form>'],
    ['svg link xlink:href', '<svg><a xlink:href="javascript:alert(1)"><text y="20">x</text></a></svg>'],
    ['svg link href', '<svg><a href="javascript:alert(1)"><text y="20">x</text></a></svg>'],
    ['svg animate to a script URL', '<svg><a><animate attributeName="href" values="javascript:alert(1)"/><text y="20">x</text></a></svg>'],
    ['svg set to a script URL', '<svg><a><set attributeName="href" to="javascript:alert(1)"/><text y="20">x</text></a></svg>'],
    ['svg use of a data document', '<svg><use href="data:image/svg+xml,<svg id=x xmlns=http://www.w3.org/2000/svg><script>alert(1)</script></svg>#x"/></svg>'],
    ['svg foreignObject', '<svg><foreignObject><iframe srcdoc="<script>alert(1)</script>"></iframe></foreignObject></svg>'],
    ['math href', '<math><mtext><a xlink:href="javascript:alert(1)">x</a></mtext></math>'],
    ['math annotation-xml', '<math><annotation-xml encoding="text/html"><script>alert(1)</script></annotation-xml></math>'],
    ['namespace confusion (mXSS)', '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;/mglyph&gt;&lt;img src=1 onerror=alert(1)&gt;">'],
    ['namespace confusion via svg', '<svg></p><style><a id="</style><img src=1 onerror=alert(1)>">'],
    ['noscript break-out', '<noscript><p title="</noscript><img src=x onerror=alert(1)>">'],
    ['template content', '<template><script>alert(1)</script><img src=x onerror=alert(1)></template>'],
    ['object', '<object data="javascript:alert(1)"></object>'],
    ['embed', '<embed src="javascript:alert(1)">'],
    ['meta refresh', '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">'],
    ['base href', '<base href="javascript:alert(1)//">'],
    ['link stylesheet', '<link rel="stylesheet" href="https://evil.example/x.css">'],
    ['iframe javascript: src', '<iframe src="javascript:alert(1)"></iframe>'],
    ['iframe data: document', '<iframe src="data:text/html,<script>alert(1)</script>"></iframe>'],
    ['iframe data: document, base64', '<iframe src="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="></iframe>'],
    ['iframe srcdoc', '<iframe srcdoc="<script>parent.alert(1)</script>"></iframe>'],
    ['iframe onload', '<iframe src="https://example.com" onload="alert(1)"></iframe>'],
  ])('%s', (_label, payload) => {
    expectInert(payload);
  });

  it('leaves nothing executable when several vectors are nested', () => {
    expectInert(
      '<div><svg><style><![CDATA[</style><img src=x onerror=alert(1)>]]></style></svg>' +
        '<form><math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)>',
    );
  });
});

describe('sanitiser — <style> is forbidden everywhere', () => {
  it.each([
    ['plain', '<style>body{display:none}</style><p>kept</p>'],
    ['inside svg', '<svg><style>*{fill:red}</style><circle r="1"/></svg><p>kept</p>'],
    ['inside math', '<math><style>*{color:red}</style></math><p>kept</p>'],
    ['with an import', '<style>@import "https://evil.example/x.css";</style><p>kept</p>'],
  ])('%s', (_label, payload) => {
    for (const { via, host, markup } of both(payload)) {
      expect(host.querySelector('style'), `${via}: ${markup}`).toBeNull();
      expect(markup, via).not.toMatch(/display:none|fill:red|color:red|@import/);
      expect(host.querySelector('p')?.textContent, via).toBe('kept');
    }
  });

  it('keeps the style attribute, which the rules allow', () => {
    for (const { host } of both('<p style="color: red">x</p>')) {
      expect(host.querySelector('p')?.getAttribute('style')).toBe('color: red');
    }
  });
});

describe('sanitiser — anchors', () => {
  it('forces target=_blank over any given target and keeps a given rel', () => {
    const html =
      '<a href="https://a.example" target="_self">a</a><a href="https://b.example" target="_top" rel="me">b</a>' +
      '<a name="anchor-only">c</a><a href="obsidian://open?vault=v">d</a>';
    for (const { via, host } of both(html)) {
      const anchors = Array.from(host.querySelectorAll('a'));
      expect(anchors.length, via).toBe(4);
      for (const a of anchors) expect(a.getAttribute('target'), via).toBe('_blank');
      expect(anchors.map((a) => a.getAttribute('rel')), via).toEqual(['noopener nofollow', 'me', 'noopener nofollow', 'noopener nofollow']);
      expect(anchors[3]?.getAttribute('href'), via).toBe('obsidian://open?vault=v');
    }
  });

  it('hardens anchors inside svg too', () => {
    for (const { via, host } of both('<svg><a href="https://a.example"><text y="20">x</text></a></svg>')) {
      const a = host.querySelector('svg a');
      expect(a, via).not.toBeNull();
      expect(a?.getAttribute('target'), via).toBe('_blank');
      expect(a?.getAttribute('rel'), via).toBe('noopener nofollow');
    }
  });

  it('keeps unknown protocols but not script or data ones', () => {
    const html =
      '<a href="obsidian://open">o</a><a href="file:///tmp/x">f</a><a href="app://local/x">p</a><a href="zotero://select/items/1">z</a>' +
      '<a href="data:text/html,x">d</a><a href="livescript:x">l</a>';
    for (const { via, host } of both(html)) {
      const hrefs = Array.from(host.querySelectorAll('a'), (a) => a.getAttribute('href'));
      expect(hrefs, via).toEqual(['obsidian://open', 'file:///tmp/x', 'app://local/x', 'zotero://select/items/1', null, null]);
    }
  });
});

describe('sanitiser — iframes', () => {
  const DEFAULT = 'allow-forms allow-presentation allow-same-origin allow-scripts allow-modals';

  it('gives an iframe without sandbox exactly the default token list', () => {
    for (const { via, host } of both('<iframe src="https://example.com/embed" frameborder="0" allowfullscreen></iframe>')) {
      const frame = host.querySelector('iframe');
      expect(frame?.getAttribute('sandbox'), via).toBe(DEFAULT);
      expect(frame?.getAttribute('src'), via).toBe('https://example.com/embed');
      expect(frame?.getAttribute('frameborder'), via).toBe('0');
      expect(frame?.hasAttribute('allowfullscreen'), via).toBe(true);
    }
  });

  it('keeps an empty sandbox empty: the strictest setting is not replaced by the default', () => {
    for (const html of ['<iframe sandbox src="https://example.com"></iframe>', '<iframe sandbox="" src="https://example.com"></iframe>']) {
      for (const { via, host } of both(html)) {
        expect(host.querySelector('iframe')?.getAttribute('sandbox'), `${via}: ${html}`).toBe('');
      }
    }
  });

  it('drops every sandbox token outside the permitted six, whatever its case', () => {
    const html =
      '<iframe src="https://example.com" sandbox="allow-scripts allow-top-navigation allow-popups-to-escape-sandbox ' +
      'ALLOW-TOP-NAVIGATION-BY-USER-ACTIVATION allow-downloads allow-pointer-lock allow-popups allow-forms Allow-Modals ' +
      'allow-same-origin allow-presentation allow-orientation-lock allow-storage-access-by-user-activation"></iframe>';
    for (const { via, host } of both(html)) {
      const tokens = (host.querySelector('iframe')?.getAttribute('sandbox') ?? '').split(/\s+/).filter(Boolean);
      expect(tokens.map((token) => token.toLowerCase()).sort(), via).toEqual([
        'allow-forms',
        'allow-modals',
        'allow-popups',
        'allow-presentation',
        'allow-same-origin',
        'allow-scripts',
      ]);
    }
  });

  it('does not treat a token that merely starts with a permitted one as permitted', () => {
    for (const { via, host } of both('<iframe src="https://example.com" sandbox="allow-popups-to-escape-sandbox allow-scripts-x"></iframe>')) {
      expect(host.querySelector('iframe')?.getAttribute('sandbox'), via).toBe('');
    }
  });

  it('filters allow to the permitted features and drops the powerful ones', () => {
    const html =
      '<iframe src="https://example.com" allow="camera; microphone *; fullscreen *; geolocation; encrypted-media; ' +
      'Picture-In-Picture; display-capture; clipboard-write; autoplay; sync-xhr \'self\'"></iframe>';
    for (const { via, host } of both(html)) {
      const allow = host.querySelector('iframe')?.getAttribute('allow') ?? '';
      const features = allow.split(';').map((entry) => entry.trim().split(/\s+/)[0]?.toLowerCase()).filter(Boolean);
      expect(features.sort(), via).toEqual(['encrypted-media', 'fullscreen', 'picture-in-picture', 'sync-xhr']);
      expect(allow, via).not.toMatch(/camera|microphone|geolocation|display-capture|clipboard|autoplay/i);
    }
  });

  it('applies the iframe rules inside other elements as well', () => {
    for (const { via, host } of both('<div><blockquote><iframe src="https://example.com" sandbox="allow-top-navigation"></iframe></blockquote></div>')) {
      expect(host.querySelector('blockquote > iframe')?.getAttribute('sandbox'), via).toBe('');
    }
  });
});

describe('sanitiser — DOM clobbering does not break the hardening', () => {
  it.each([
    ['form with an input named nodeName', '<form><input name="nodeName"><input name="nodeType"></form><a href="https://a.example" target="_self">x</a>'],
    ['form with inputs named after attribute methods', '<form id="f"><input name="getAttribute"><input name="setAttribute"><input name="hasAttribute"><input name="attributes"></form><a href="https://a.example">x</a>'],
    ['anchor wrapped in a clobbering form', '<form><input name="nodeName"><a href="https://a.example" target="_self">x</a></form>'],
    ['iframe wrapped in a clobbering form', '<form><input name="getAttribute"><iframe src="https://example.com"></iframe></form>'],
  ])('%s', (_label, payload) => {
    let results: ReturnType<typeof both> = [];
    expect(() => {
      results = both(payload);
    }).not.toThrow();
    for (const { via, host } of results) {
      for (const a of Array.from(host.querySelectorAll('a'))) expect(a.getAttribute('target'), via).toBe('_blank');
      for (const frame of Array.from(host.querySelectorAll('iframe'))) {
        expect(frame.getAttribute('sandbox'), via).toBe('allow-forms allow-presentation allow-same-origin allow-scripts allow-modals');
      }
    }
  });
});

describe('sanitiser — window.DOMPurify', () => {
  it('hardens links and frames for callers of the global as well', () => {
    installHtmlGlobals();
    const purify = (window as unknown as { DOMPurify: { sanitize(html: string, config?: object): string } }).DOMPurify;
    const host = document.createElement('div');
    host.innerHTML = purify.sanitize('<a href="https://a.example" target="_self" onclick="x()">x</a><script>alert(1)</script>');
    expect(host.querySelector('script')).toBeNull();
    expect(host.querySelector('a')?.getAttribute('target')).toBe('_blank');
    expect(host.querySelector('a')?.hasAttribute('onclick')).toBe(false);
    host.innerHTML = purify.sanitize('<iframe src="https://example.com"></iframe>', { ADD_TAGS: ['iframe'] });
    expect(host.querySelector('iframe')?.getAttribute('sandbox')).toBe('allow-forms allow-presentation allow-same-origin allow-scripts allow-modals');
  });

  it("is not reconfigured by the app's own calls", () => {
    installHtmlGlobals();
    const purify = (window as unknown as { DOMPurify: { sanitize(html: string, config?: object): string } }).DOMPurify;
    sanitizeHtml('<iframe src="https://example.com"></iframe>');
    // A caller that passes no configuration gets the library defaults, which have no iframes.
    expect(purify.sanitize('<iframe src="https://example.com"></iframe><p>x</p>')).toBe('<p>x</p>');
  });
});
