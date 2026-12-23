import { describe, expect, it } from 'vitest';
import { groupByLine, lineContext } from './context';

const range = (text: string, needle: string, from: number = 0): [number, number] => {
  const at = text.indexOf(needle, from);
  return [at, at + needle.length];
};

describe('match context', () => {
  it('shows the line of the hit without its block markers', () => {
    const text = '# Title\n\n- [ ] A task with [[Target]] in it\n\nlast line';
    const context = lineContext(text, [range(text, '[[Target]]')]);
    expect(context.text).toBe('A task with [[Target]] in it');
    expect(context.line).toBe(2);
    expect(context.text.slice(...context.highlights[0]!)).toBe('[[Target]]');
  });

  it('keeps the markers when the hit is inside them', () => {
    const text = '## [[Target]] heading';
    const context = lineContext(text, [range(text, '[[Target]]')]);
    expect(context.text.slice(...context.highlights[0]!)).toBe('[[Target]]');
    expect(context.text).toBe('[[Target]] heading');
  });

  it('shortens a long line around the hit, at word boundaries', () => {
    const text = `${'before '.repeat(60)}the [[Target]] here${' after'.repeat(60)}`;
    const context = lineContext(text, [range(text, '[[Target]]')], { reach: 40 });
    expect(context.text.startsWith('…')).toBe(true);
    expect(context.text.endsWith('…')).toBe(true);
    expect(context.text.length).toBeLessThan(110);
    expect(context.text.slice(...context.highlights[0]!)).toBe('[[Target]]');
    // Words are not cut in half.
    expect(context.text).toMatch(/^…before /);
    expect(context.text).toMatch(/ after…$/);
  });

  it('adds the neighbouring lines when asked to', () => {
    const text = 'line above\nhit [[Target]] here\nline below\nfurther down';
    const context = lineContext(text, [range(text, '[[Target]]')], { extra: true });
    expect(context.text).toBe('line above\nhit [[Target]] here\nline below');
    expect(context.text.slice(...context.highlights[0]!)).toBe('[[Target]]');
    expect(context.line).toBe(1);
  });

  it('handles CRLF and a hit on the last line', () => {
    const text = 'first\r\nsecond [[Target]]';
    const context = lineContext(text, [range(text, '[[Target]]')]);
    expect(context.text).toBe('second [[Target]]');
    expect(context.line).toBe(1);
    expect(lineContext('a [[T]]\r\nb', [[2, 7]]).text).toBe('a [[T]]');
  });

  it('puts close hits of a line together and distant ones apart', () => {
    const close = 'see [[A]] and [[B]]\nand [[C]]';
    expect(groupByLine(close, [range(close, '[[C]]'), range(close, '[[A]]'), range(close, '[[B]]')])).toEqual([
      [range(close, '[[A]]'), range(close, '[[B]]')],
      [range(close, '[[C]]')],
    ]);
    const far = `[[A]] ${'word '.repeat(80)}[[A]] end`;
    const groups = groupByLine(far, [range(far, '[[A]]'), range(far, '[[A]]', 10)]);
    expect(groups).toHaveLength(2);
    const second = lineContext(far, groups[1]!);
    expect(second.text.startsWith('…')).toBe(true);
    expect(second.text.endsWith('[[A]] end')).toBe(true);
    expect(second.text.slice(...second.highlights[0]!)).toBe('[[A]]');
  });
});
