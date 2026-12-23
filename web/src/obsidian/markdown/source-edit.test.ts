// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { lineRange, replaceCodeBlock, toggleTaskOnLine } from './source-edit';

describe('lineRange', () => {
  it('finds a line without its ending, for LF, CRLF and a lone CR', () => {
    expect(lineRange('ab\ncd\n', 0)).toEqual([0, 2]);
    expect(lineRange('ab\ncd\n', 1)).toEqual([3, 5]);
    expect(lineRange('ab\ncd\n', 2)).toEqual([6, 6]);
    expect(lineRange('ab\r\ncd', 1)).toEqual([4, 6]);
    expect(lineRange('ab\rcd', 1)).toEqual([3, 5]);
    expect(lineRange('ab', 1)).toBeNull();
    expect(lineRange('ab', -1)).toBeNull();
    expect(lineRange('', 0)).toEqual([0, 0]);
  });
});

describe('toggleTaskOnLine', () => {
  it('turns a space into x and anything else into a space', () => {
    expect(toggleTaskOnLine('- [ ] a', 0)).toBe('- [x] a');
    expect(toggleTaskOnLine('- [x] a', 0)).toBe('- [ ] a');
    expect(toggleTaskOnLine('- [/] a', 0)).toBe('- [ ] a');
    expect(toggleTaskOnLine('- [🎉] a', 0)).toBe('- [ ] a');
  });

  it('handles ordered lists, other bullets, nesting and quotes, and touches only its line', () => {
    expect(toggleTaskOnLine('1. [ ] a\n2) [ ] b', 1)).toBe('1. [ ] a\n2) [x] b');
    expect(toggleTaskOnLine('* [ ] a\r\n\t+ [ ] b\r\n', 1)).toBe('* [ ] a\r\n\t+ [x] b\r\n');
    expect(toggleTaskOnLine('> - [ ] quoted', 0)).toBe('> - [x] quoted');
    expect(toggleTaskOnLine('> > 1. [x] deep [ ] not this', 0)).toBe('> > 1. [ ] deep [ ] not this');
  });

  it('leaves a line that is not a task alone', () => {
    expect(toggleTaskOnLine('- [] a', 0)).toBeNull();
    expect(toggleTaskOnLine('- [xx] a', 0)).toBeNull();
    expect(toggleTaskOnLine('text [ ] a', 0)).toBeNull();
    expect(toggleTaskOnLine('- [ ] a', 5)).toBeNull();
  });
});

describe('replaceCodeBlock', () => {
  it('replaces the lines between the fences', () => {
    expect(replaceCodeBlock('a\n\n```js\nold\nolder\n```\n\nb', 2, 5, 'new')).toBe('a\n\n```js\nnew\n```\n\nb');
    expect(replaceCodeBlock('```js\n```', 0, 1, 'one\ntwo')).toBe('```js\none\ntwo\n```');
    expect(replaceCodeBlock('```js\nold\n```', 0, 2, '')).toBe('```js\n```');
  });

  it('keeps the block where it is nested: list indentation and quote markers', () => {
    expect(replaceCodeBlock('- item\n  ```js\n  old\n  ```', 1, 3, 'a\nb')).toBe('- item\n  ```js\n  a\n  b\n  ```');
    expect(replaceCodeBlock('> ~~~py\n> old\n> ~~~\n', 0, 2, 'new')).toBe('> ~~~py\n> new\n> ~~~\n');
  });

  it('matches the closing fence by character and length', () => {
    expect(replaceCodeBlock('````md\n```\ninner\n```\n````', 0, 4, 'x')).toBe('````md\nx\n````');
  });

  it('keeps CRLF line endings', () => {
    expect(replaceCodeBlock('```js\r\nold\r\n```\r\n', 0, 2, 'a\nb')).toBe('```js\r\na\r\nb\r\n```\r\n');
  });

  it('handles a block without a closing fence and refuses an indented block', () => {
    expect(replaceCodeBlock('```js\nold\nolder', 0, 2, 'new')).toBe('```js\nnew');
    expect(replaceCodeBlock('    indented', 0, 0, 'new')).toBeNull();
    expect(replaceCodeBlock('text', 3, 3, 'new')).toBeNull();
  });
});
