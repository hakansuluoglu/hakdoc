// @vitest-environment jsdom
// Math is typeset from note text and inserted without passing the HTML sanitiser, so what MathJax
// emits has to meet the same rules itself (design/compat/markdown.md 2.15): no script or data URLs,
// no event handlers, links that open outside the app. Runs under jsdom like the other MathJax tests.
import { describe, expect, it } from 'vitest';
import { finishRenderMath, loadMathJax, renderMath } from './loaders';

/** Every `name=value` attribute in the element's tree, the element itself included. */
function attributes(root: Element): string[] {
  const out: string[] = [];
  for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
    for (const name of el.getAttributeNames()) out.push(`${name}=${el.getAttribute(name) ?? ''}`);
  }
  return out;
}

function expectNoScriptUrls(el: Element, source: string): void {
  for (const attribute of attributes(el)) {
    const compact = attribute.replace(/[\u0000-\u0020]/g, '');
    expect(compact, `${source} -> ${attribute}`).not.toMatch(/=(?:\w+script|data):/i);
    expect(attribute, `${source} -> ${attribute}`).not.toMatch(/^on/i);
  }
}

const SCRIPT_LINKS = [
  '\\href{javascript:alert(1)}{x}',
  '\\href{JaVaScRiPt:alert(1)}{x}',
  '\\href{ javascript:alert(1)}{x}',
  '\\href{vbscript:msgbox(1)}{x}',
  '\\href{data:text/html,<script>alert(1)</script>}{x}',
  '\\mmlToken{mi}[href="javascript:alert(1)"]{x}',
  '\\frac{\\href{javascript:alert(1)}{a}}{\\href{javascript:alert(2)}{b}}',
];

describe('MathJax output — hostile TeX', () => {
  it('a placeholder rendered before MathJax was loaded is upgraded without a script link', async () => {
    const el = renderMath('\\href{javascript:alert(1)}{x}', false);
    expect(el.querySelector('mjx-math')).toBeNull();
    await finishRenderMath();
    expect(el.querySelector('mjx-math')).not.toBeNull();
    expectNoScriptUrls(el, 'placeholder');
    expect(el.querySelector('a')?.hasAttribute('href') ?? false).toBe(false);
  }, 30_000);

  it.each(SCRIPT_LINKS)('%s carries no script or data URL', async (source) => {
    await loadMathJax();
    for (const display of [false, true]) {
      const el = renderMath(source, display);
      expect(el.querySelector('mjx-merror'), source).toBeNull();
      expectNoScriptUrls(el, source);
      // The visible text is still typeset.
      expect(el.querySelector('mjx-mi'), source).not.toBeNull();
    }
  });

  it('keeps an ordinary link and makes it open outside the app, as the sanitiser does for anchors', async () => {
    await loadMathJax();
    const el = renderMath('\\href{https://example.com/a?b=c}{x}', false);
    const anchor = el.querySelector('a');
    expect(anchor?.getAttribute('href')).toBe('https://example.com/a?b=c');
    expect(anchor?.getAttribute('target')).toBe('_blank');
    expect(anchor?.getAttribute('rel')).toBe('noopener nofollow');
  });

  it('keeps unknown protocols, which the sanitiser also allows', async () => {
    await loadMathJax();
    expect(renderMath('\\href{obsidian://open?vault=v}{x}', false).querySelector('a')?.getAttribute('href')).toBe('obsidian://open?vault=v');
  });

  it('never turns TeX text into markup', async () => {
    await loadMathJax();
    for (const source of ['\\text{<img src=x onerror=alert(1)>}', '\\texttt{<script>alert(1)</script>}', '\\unicode{x3C}script\\unicode{x3E}']) {
      const el = renderMath(source, false);
      expect(el.querySelector('img, script, iframe'), source).toBeNull();
      expectNoScriptUrls(el, source);
    }
  });
});
