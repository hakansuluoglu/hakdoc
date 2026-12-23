// @vitest-environment node
// The palette is generated in OKLCH; the stylesheet carries its sRGB output. These tests keep the
// two in step and hold the contrast targets against the values the browser would actually resolve.
import { describe, expect, it } from 'vitest';
import { readCss, resolveColor, schemeTokens } from './css-test-utils';
import { ACCENT, contrast, hslToRgb, oklchToRgb, parseHex, renderPaletteCss, toHex, type Rgb } from './palette';

describe('palette', () => {
  it('tokens-palette.css is what palette.ts generates', () => {
    expect(readCss('tokens-palette.css')).toBe(renderPaletteCss());
  });

  it('converts OKLCH to sRGB', () => {
    expect(toHex(oklchToRgb({ l: 1, c: 0, h: 0 }))).toBe('#ffffff');
    expect(toHex(oklchToRgb({ l: 0, c: 0, h: 0 }))).toBe('#000000');
    // sRGB red is oklch(0.628 0.2577 29.23).
    expect(oklchToRgb({ l: 0.62796, c: 0.25768, h: 29.234 })).toEqual([255, 0, 0]);
    // Out of gamut: chroma is reduced, never clipped per channel into another hue.
    const [r, g, b] = oklchToRgb({ l: 0.7, c: 0.4, h: 150 });
    expect(g).toBeGreaterThan(r);
    expect(g).toBeGreaterThan(b);
  });

  it('measures contrast as WCAG does', () => {
    expect(contrast([255, 255, 255], [0, 0, 0])).toBeCloseTo(21, 5);
    expect(contrast(parseHex('#767676'), [255, 255, 255])).toBeCloseTo(4.54, 2);
    expect(hslToRgb(ACCENT.h, 1, 0.5)).toEqual([255, 128, 0]);
  });
});

describe.each(['dark', 'light'] as const)('contrast, %s scheme', (scheme) => {
  const tokens = schemeTokens(scheme);
  const color = (name: string): Rgb => resolveColor(name, tokens);
  const ratio = (fg: string, bg: string): number => contrast(color(fg), color(bg));
  const surfaces = ['--background-primary', '--background-primary-alt', '--background-secondary', '--background-secondary-alt', '--modal-background', '--menu-background'];

  it('body text reaches 7:1 on every surface', () => {
    for (const bg of surfaces) expect(ratio('--text-normal', bg), bg).toBeGreaterThanOrEqual(7);
  });

  it('secondary text reaches 4.5:1 on every surface, and 7:1 on the note', () => {
    for (const bg of surfaces) expect(ratio('--text-muted', bg), bg).toBeGreaterThanOrEqual(4.5);
    expect(ratio('--text-muted', '--background-primary')).toBeGreaterThanOrEqual(7);
  });

  it('tertiary text stays readable', () => {
    for (const bg of ['--background-primary', '--background-secondary', '--background-secondary-alt']) expect(ratio('--text-faint', bg), bg).toBeGreaterThanOrEqual(4.5);
    for (const bg of ['--background-primary-alt', '--modal-background']) expect(ratio('--text-faint', bg), bg).toBeGreaterThanOrEqual(4);
  });

  it('accent text and text on the accent reach 4.5:1', () => {
    for (const bg of ['--background-primary', '--background-secondary', '--background-primary-alt']) expect(ratio('--text-accent', bg), bg).toBeGreaterThanOrEqual(4.5);
    expect(ratio('--text-on-accent', '--interactive-accent')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('--text-on-accent', '--interactive-accent-hover')).toBeGreaterThanOrEqual(4.5);
  });

  it('boundaries of controls reach 3:1', () => {
    for (const edge of ['--checkbox-border-color', '--background-modifier-border-focus', '--interactive-accent']) {
      for (const bg of ['--background-primary', '--background-secondary']) expect(ratio(edge, bg), `${edge} on ${bg}`).toBeGreaterThanOrEqual(3);
    }
  });

  it('named colours work as text on the note and on code', () => {
    for (const hue of ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink']) {
      expect(ratio(`--color-${hue}`, '--background-primary'), hue).toBeGreaterThanOrEqual(4.5);
      expect(ratio(`--color-${hue}`, '--code-background'), `${hue} on code`).toBeGreaterThanOrEqual(4.5);
    }
    for (const token of ['--code-comment', '--code-function', '--code-keyword', '--code-string', '--code-value', '--code-property', '--code-tag', '--code-operator', '--code-punctuation']) {
      expect(ratio(token, '--code-background'), token).toBeGreaterThanOrEqual(4.5);
    }
    for (const token of ['--text-error', '--text-warning', '--text-success']) expect(ratio(token, '--background-primary'), token).toBeGreaterThanOrEqual(4.5);
  });

  it('the `-rgb` twins match their colours', () => {
    for (const hue of ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink']) {
      expect(tokens.get(`--color-${hue}-rgb`)).toBe(color(`--color-${hue}`).join(', '));
    }
  });
});
