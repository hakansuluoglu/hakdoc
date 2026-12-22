// @vitest-environment jsdom
// The real MathJax, which needs a DOM it recognises: it starts under jsdom but not under happy-dom.
import { describe, expect, it } from 'vitest';
import { finishRenderMath, loadMathJax, renderMath } from './loaders';

const g = window as unknown as Record<string, any>;

function styleSheet(): HTMLStyleElement | null {
  return document.head.querySelector<HTMLStyleElement>('style#MJX-CHTML-styles');
}

describe('MathJax', () => {
  it('renderMath before loading returns a placeholder with the source, upgraded in place once MathJax is there', async () => {
    expect(g.MathJax).toBeUndefined();
    const el = renderMath('a^2 + b^2', false);
    expect(el.tagName.toLowerCase()).toBe('mjx-container');
    expect(el.classList.contains('MathJax')).toBe(true);
    expect(el.getAttribute('jax')).toBe('CHTML');
    expect(el.hasAttribute('display')).toBe(false);
    expect(el.textContent).toBe('a^2 + b^2');
    expect(el.querySelector('mjx-math')).toBeNull();

    await finishRenderMath();
    // Same element, now typeset.
    expect(el.querySelector('mjx-math')).not.toBeNull();
    expect(el.querySelector('mjx-msup')).not.toBeNull();
    expect(el.textContent).not.toContain('a^2');
  }, 30_000);

  it('loadMathJax resolves with nothing, publishes window.MathJax and is idempotent', async () => {
    const first = loadMathJax();
    expect(loadMathJax()).toBe(first);
    expect(await first).toBeUndefined();
    expect(typeof g.MathJax.tex2chtml).toBe('function');
    expect(typeof g.MathJax.version).toBe('string');
    expect(g.MathJax.version.startsWith('3.')).toBe(true);
  });

  it('renders inline math as mjx-container.MathJax[jax="CHTML"]', async () => {
    await loadMathJax();
    const el = renderMath('x^2', false);
    expect(el.tagName.toLowerCase()).toBe('mjx-container');
    expect(el.classList.contains('MathJax')).toBe(true);
    expect(el.getAttribute('jax')).toBe('CHTML');
    expect(el.hasAttribute('display')).toBe(false);
    expect(el.querySelector('mjx-math mjx-msup')).not.toBeNull();
  });

  it('renders display math with display="true"', async () => {
    await loadMathJax();
    const el = renderMath('\\frac{1}{2}', true);
    expect(el.getAttribute('jax')).toBe('CHTML');
    expect(el.getAttribute('display')).toBe('true');
    expect(el.querySelector('mjx-mfrac')).not.toBeNull();
  });

  it('shows a TeX error as an error box instead of throwing', async () => {
    await loadMathJax();
    const el = renderMath('\\frac{1', false);
    expect(el.tagName.toLowerCase()).toBe('mjx-container');
    expect(el.querySelector('mjx-merror')).not.toBeNull();
  });

  it('supports the common extensions without loading anything further', async () => {
    await loadMathJax();
    for (const source of ['\\mathbb{R}', '\\begin{align} a &= b \\\\ c &= d \\end{align}', '\\boldsymbol{x}', '\\ce{H2O}', '\\cancel{x}']) {
      expect(renderMath(source, true).querySelector('mjx-merror'), source).toBeNull();
    }
  });

  it('installs one stylesheet whose font sources are real asset URLs, not the placeholder', async () => {
    await loadMathJax();
    const sheets = document.head.querySelectorAll('style#MJX-CHTML-styles');
    expect(sheets.length).toBe(1);
    const css = sheets[0]?.textContent ?? '';
    expect(css).toContain('@font-face');
    expect(css).not.toContain('mathjax-fonts.invalid');
    const sources = Array.from(css.matchAll(/url\("([^"]+)"\) format\("woff"\)/g), (match) => match[1] as string);
    expect(sources.length).toBeGreaterThan(20);
    for (const source of sources) expect(source).toMatch(/MathJax_[A-Za-z0-9-]+.*\.woff|^data:/);
  });

  it('finishRenderMath adds the rules for newly used characters to that same stylesheet', async () => {
    await loadMathJax();
    await finishRenderMath();
    const sheet = styleSheet();
    const before = sheet?.sheet?.cssRules.length ?? 0;
    expect(before).toBeGreaterThan(0);

    renderMath('\\oint \\aleph \\mho \\Game', true);
    await finishRenderMath();
    expect(styleSheet()).toBe(sheet);
    expect(sheet?.sheet?.cssRules.length ?? 0).toBeGreaterThan(before);

    // Nothing new: nothing added.
    const settled = sheet?.sheet?.cssRules.length ?? 0;
    await finishRenderMath();
    expect(sheet?.sheet?.cssRules.length).toBe(settled);
  });

  it('re-attaches the stylesheet when something removed it', async () => {
    await loadMathJax();
    const sheet = styleSheet();
    sheet?.remove();
    expect(styleSheet()).toBeNull();
    await finishRenderMath();
    expect(styleSheet()).toBe(sheet);
  });

  it('does not typeset the page by itself and has the context menu off', async () => {
    await loadMathJax();
    expect(g.MathJax.config.startup.typeset).toBe(false);
    expect(g.MathJax.config.options.enableMenu).toBe(false);
  });
});
