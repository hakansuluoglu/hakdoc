import { describe, expect, it } from 'vitest';
import { blockPrefixLength, inlineToPlain, parseInline, renderInline, wikilinkDisplay } from './inline';

describe('inline snippets', () => {
  it('reads a heading as plain words', () => {
    expect(inlineToPlain('**Bold** and *soft* `code` ~~gone~~ ==lit==')).toBe('Bold and soft code gone lit');
    expect(inlineToPlain('See [[Target Note|the target]] and [[Other#Part]]')).toBe('See the target and Other > Part');
    expect(inlineToPlain('A [label](https://example.com/a_(b)) here')).toBe('A label here');
    expect(inlineToPlain('snake_case_name stays, 2 * 3 * 4 too')).toBe('snake_case_name stays, 2 * 3 * 4 too');
    expect(inlineToPlain('Escaped \\*stars\\*')).toBe('Escaped *stars*');
    expect(inlineToPlain('')).toBe('');
  });

  it('shows a link by its display text', () => {
    expect(wikilinkDisplay('Note')).toBe('Note');
    expect(wikilinkDisplay('Note|Alias')).toBe('Alias');
    expect(wikilinkDisplay('Note#Heading')).toBe('Note > Heading');
    expect(wikilinkDisplay('Note#^block')).toBe('Note > block');
    expect(wikilinkDisplay('#Heading')).toBe('Heading');
  });

  it('keeps the source range of each run', () => {
    const text = 'Go to [[Roadmap]] **now**';
    const segments = parseInline(text);
    expect(segments.map((segment) => segment.text)).toEqual(['Go to ', 'Roadmap', ' ', 'now']);
    expect(text.slice(segments[1]!.from, segments[1]!.to)).toBe('[[Roadmap]]');
    expect(segments[3]!.marks).toEqual(['strong']);
    expect(text.slice(segments[3]!.from, segments[3]!.to)).toBe('now');
  });

  it('measures the block markers a line starts with', () => {
    expect(blockPrefixLength('- Project hub')).toBe(2);
    expect(blockPrefixLength('  - [ ] Task')).toBe(8);
    expect(blockPrefixLength('> > quoted')).toBe(4);
    expect(blockPrefixLength('## Heading')).toBe(3);
    expect(blockPrefixLength('12. Step')).toBe(4);
    expect(blockPrefixLength('Plain - text')).toBe(0);
    expect(blockPrefixLength('#tag at start')).toBe(0);
  });

  it('marks the matched parts and nothing else', () => {
    const el = document.createElement('div');
    const text = 'Project hub: [[Roadmap]] and **bold Roadmap** text';
    const link = text.indexOf('[[');
    renderInline(el, text, [[link, link + '[[Roadmap]]'.length]]);
    const matched = Array.from(el.querySelectorAll('.search-result-file-matched-text')).map((node) => node.textContent);
    expect(matched).toEqual(['Roadmap']);
    expect(el.textContent).toBe('Project hub: Roadmap and bold Roadmap text');
    expect(el.querySelector('strong')?.textContent).toBe('bold Roadmap');
  });

  it('cuts a plain run exactly at the edges of a highlight', () => {
    const el = document.createElement('div');
    renderInline(el, 'the roadmap is long', [[4, 11]]);
    expect(Array.from(el.children).map((node) => [node.textContent, node.className])).toEqual([
      ['the ', ''],
      ['roadmap', 'search-result-file-matched-text'],
      [' is long', ''],
    ]);
  });

  it('never produces markup from the text', () => {
    const el = document.createElement('div');
    renderInline(el, '<img src=x onerror=alert(1)> [[<b>x</b>]]');
    expect(el.querySelector('img, b')).toBeNull();
    expect(el.textContent).toBe('<img src=x onerror=alert(1)> <b>x</b>');
  });
});
