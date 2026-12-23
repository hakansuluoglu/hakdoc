// @vitest-environment node
// The palette is generated in OKLCH; the stylesheet carries its sRGB output. These tests keep the
// two in step and hold the contrast targets against the values the browser would actually resolve.
import { describe, expect, it } from 'vitest';
import { readCss, resolveColor, resolveOver, schemeTokens, substitute } from './css-test-utils';
import { ACCENT, contrast, hslToRgb, mix, oklchToRgb, parseHex, renderPaletteCss, toHex, type Rgb } from './palette';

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
    const edges = ['--checkbox-border-color', '--background-modifier-border-focus', '--interactive-accent', '--pill-border-color', '--slider-track-background'];
    for (const edge of edges) {
      for (const bg of ['--background-primary', '--background-secondary']) expect(ratio(edge, bg), `${edge} on ${bg}`).toBeGreaterThanOrEqual(3);
    }
    // Buttons, selects and pill buttons draw their edge with the input shadow; text fields with the same token.
    for (const shadow of ['--input-shadow', '--input-shadow-hover']) {
      const ring = /inset 0 0 0 1px (#[0-9a-f]{6})/.exec(substitute(tokens.get(shadow) ?? '', tokens))?.[1];
      expect(ring, shadow).toBeDefined();
      for (const bg of ['--background-primary', '--background-secondary']) expect(contrast(parseHex(ring as string), color(bg)), `${shadow} on ${bg}`).toBeGreaterThanOrEqual(3);
    }
  });

  it('text stays readable on tinted surfaces', () => {
    // Tags: accent text on the accent wash, on the note and on a sidebar.
    for (const bg of ['--background-primary', '--background-secondary']) {
      for (const [fg, tint] of [['--tag-color', '--tag-background'], ['--tag-color-hover', '--tag-background-hover']] as const) {
        expect(contrast(color(fg), resolveOver(tint, bg, tokens)), `${fg} on ${tint} over ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    // Callouts: the title in the callout colour, body text, links and tags, all on the callout tint.
    const strength = Number.parseFloat(tokens.get('--hd-tint-strength') ?? '') / 100;
    expect(strength).toBeGreaterThan(0);
    for (const type of ['default', 'summary', 'info', 'todo', 'important', 'tip', 'success', 'question', 'warning', 'fail', 'error', 'bug', 'example', 'quote']) {
      const tinted = mix(color(`--callout-${type}`), color('--background-primary'), strength);
      expect(contrast(color(`--callout-${type}`), tinted), `${type} title`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(color('--text-normal'), tinted), `${type} body`).toBeGreaterThanOrEqual(7);
      expect(contrast(color('--text-accent'), tinted), `${type} link`).toBeGreaterThanOrEqual(4.5);
    }
    // Current and selected rows.
    for (const tint of ['--nav-item-background-active', '--nav-item-background-selected', '--background-modifier-hover']) {
      expect(contrast(color('--text-normal'), resolveOver(tint, '--background-secondary', tokens)), tint).toBeGreaterThanOrEqual(7);
      expect(contrast(color('--text-muted'), resolveOver(tint, '--background-secondary', tokens)), `${tint}, muted`).toBeGreaterThanOrEqual(4.5);
    }
    // Highlighted text keeps the body contrast.
    for (const hue of ['', '-red', '-orange', '-yellow', '-green', '-blue', '-purple']) {
      expect(contrast(color('--text-normal'), resolveOver(`--highlight-background${hue}`, '--background-primary', tokens)), `highlight${hue}`).toBeGreaterThanOrEqual(7);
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
