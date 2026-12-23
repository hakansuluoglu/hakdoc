import { describe, expect, it } from 'vitest';
import { hangingIndentStyle } from './hanging-indent';

describe('hangingIndentStyle', () => {
  it('writes the two declarations of the reference and the width as a custom property', () => {
    const style = hangingIndentStyle(16.76);
    // design/compat/editor.md §6.3: negative text-indent, equal padding at the line start.
    expect(style).toContain('text-indent: -16.76px');
    expect(style).toContain('padding-inline-start: 16.76px');
    // The stylesheet adds its own line padding to this (styles/editor.css).
    expect(style).toContain('--hd-hanging-indent: 16.76px');
  });

  it('is applied as an inline style the browser accepts', () => {
    const el = document.body.createDiv();
    el.setAttribute('style', hangingIndentStyle(8));
    expect(el.style.getPropertyValue('--hd-hanging-indent')).toBe('8px');
    expect(el.style.textIndent).toBe('-8px');
    el.remove();
  });
});
